import {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	SingletonAction,
	WillAppearEvent,
	WillDisappearEvent,
} from "@elgato/streamdeck";
import { CalculationMethod, CalculationParameters, Coordinates, PrayerTimes } from "adhan";

// Settings typed by the user in the key settings (city, country, method, optional coordinates),
// plus values the plugin saves itself: the location cache (lat, lng, tz, cc, geoKey)
// and ackAt, the last time the key was pressed ("I prayed").
type Settings = {
	city?: string;
	country?: string;
	method?: string;
	manualLat?: string;
	manualLng?: string;
	lat?: number;
	lng?: number;
	tz?: string;
	cc?: string;
	geoKey?: string;
	ackAt?: number;
	yellowMins?: string; // minutes before Maghrib when the sun turns yellow (end of Asr's chosen time)
};
type Btn = WillAppearEvent<Settings>["action"];
type Location = { lat: number; lng: number; tz?: string; cc?: string };
// endAt: when the prayer time ends (next adhan, or sunrise for Fajr) — used for the countdown.
type Prayer = { name: string; time: Date; warnAt: Date; endAt: Date };
type Status =
	| { kind: "green"; name: string; timeStr: string }
	| { kind: "red"; name: string }
	| { kind: "blink"; name: string; left: string };
type State = {
	run: number;
	lastDrawn?: string;
	timer?: ReturnType<typeof setInterval>;
	retry?: ReturnType<typeof setTimeout>;
};

const MIN = 60_000;
const states = new Map<string, State>();
const geoCache = new Map<string, Location>();
let runCounter = 0;

class CityNotFound extends Error {}

@action({ UUID: "me.alsaiari.prayertimes.increment" })
export class IncrementCounter extends SingletonAction<Settings> {
	override onWillAppear(ev: WillAppearEvent<Settings>): Promise<void> {
		return this.refresh(ev.action, ev.payload.settings, false);
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): Promise<void> {
		return this.refresh(ev.action, ev.payload.settings, false);
	}

	// Pressing the key means "I prayed": red / blinking red -> green with the next prayer.
	override onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
		return this.refresh(ev.action, ev.payload.settings, true);
	}

	override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
		stop(ev.action.id);
		states.delete(ev.action.id);
	}

	private async refresh(btn: Btn, incoming: Settings, pressed: boolean): Promise<void> {
		stop(btn.id);
		const run = ++runCounter;
		const st: State = { run };
		states.set(btn.id, st);
		const stale = () => states.get(btn.id)?.run !== run;
		const settings: Settings = { ...incoming };

		let loc: Location;
		try {
			loc = await resolveLocation(btn, settings);
		} catch (err) {
			if (stale()) return;
			if (err instanceof CityNotFound) {
				await draw(btn, "تحقق من\nالمدينة", "red");
			} else {
				// No internet and no saved location yet: show the error and retry every minute.
				await draw(btn, "خطأ\nاتصال", "red");
				st.retry = setTimeout(() => void this.refresh(btn, incoming, pressed), MIN);
			}
			return;
		}
		if (stale()) return;

		// Save the press (or, on first install, start from "already prayed") so it survives restarts.
		if (pressed || typeof settings.ackAt !== "number") {
			settings.ackAt = Date.now();
			await btn.setSettings(settings);
		}
		if (stale()) return;

		const params = methodParams(settings.method, loc.cc);
		const yellow = yellowMinutes(settings.yellowMins);
		const ackAt = settings.ackAt ?? Date.now();

		// Everything below is calculated locally: no internet needed from here on.
		const tick = () => {
			const now = new Date();
			const status = currentStatus(loc, params, ackAt, now, yellow);
			const frame = Math.floor(now.getTime() / 600) % 2; // blink about every 0.6 s
			const sig = status.kind === "blink" ? `blink|${status.name}|${status.left}|${frame}` : JSON.stringify(status);
			if (sig === st.lastDrawn) return;
			st.lastDrawn = sig;

			if (status.kind === "green") void draw(btn, `${status.name}\n${status.timeStr}`, "green");
			else if (status.kind === "red") void draw(btn, status.name, "red");
			else void draw(btn, status.left ? `${status.name}\n${status.left}` : status.name, frame === 0 ? "red" : "dark");
		};
		tick();
		st.timer = setInterval(tick, 300);
	}
}

function stop(id: string): void {
	const st = states.get(id);
	if (st?.timer) clearInterval(st.timer);
	if (st?.retry) clearTimeout(st.retry);
}

// ---------- What the key should show right now ----------
//
// - Pressed since the last adhan            -> green, next prayer and its time.
// - Not pressed, adhan has passed           -> solid red with the prayer name.
// - Not pressed, and its time is running out -> blinking red ("pray it now"):
//     Fajr:  30 min before sunrise
//     Asr:   30 min before the sun turns yellow (setting, default 20 min before Maghrib)
//     Isha:  30 min before Islamic midnight (halfway between Maghrib and Fajr)
//     Other: 30 min before the next adhan
//   While blinking, the key also shows the time left (until sunrise for Fajr, sun yellowing for Asr, midnight for Isha, else the next adhan).
// - Next adhan arrives while still not pressed -> solid red for the new prayer, and so on.

function currentStatus(loc: Location, params: CalculationParameters, ackAt: number, now: Date, yellow: number): Status {
	const list = schedule(loc, params, now, yellow);
	let i = -1;
	for (let k = 0; k < list.length; k++) if (list[k].time <= now) i = k;

	const last = list[i];
	const next = list[i + 1];

	if (!last || ackAt >= last.time.getTime()) {
		return { kind: "green", name: next.name, timeStr: formatTime(next.time, loc.tz) };
	}
	if (now < last.warnAt) return { kind: "red", name: last.name };
	return { kind: "blink", name: last.name, left: timeLeft(last.endAt.getTime() - now.getTime()) };
}

function schedule(loc: Location, params: CalculationParameters, now: Date, yellow: number): Prayer[] {
	const coords = new Coordinates(loc.lat, loc.lng);
	const raw: { name: string; time: Date; sunrise?: Date }[] = [];

	for (let d = -1; d <= 2; d++) {
		const day = new Date(now);
		day.setDate(day.getDate() + d);
		const pt = new PrayerTimes(coords, day, params);
		raw.push(
			{ name: "Fajr", time: pt.fajr, sunrise: pt.sunrise },
			{ name: "Dhuhr", time: pt.dhuhr },
			{ name: "Asr", time: pt.asr },
			{ name: "Maghrib", time: pt.maghrib },
			{ name: "Isha", time: pt.isha },
		);
	}

	const out: Prayer[] = [];
	for (let k = 0; k < raw.length - 1; k++) {
		const p = raw[k];
		const nextTime = raw[k + 1].time.getTime();
		let warn: number;
		if (p.name === "Fajr" && p.sunrise) warn = p.sunrise.getTime() - 30 * MIN;
		// Isha: 30 min before Islamic midnight (halfway between Maghrib and the next Fajr).
		else if (p.name === "Isha" && k > 0) warn = midnight(raw[k - 1].time, raw[k + 1].time) - 30 * MIN;
		// Asr: 30 min before the sun turns yellow (yellow = minutes before Maghrib).
		else if (p.name === "Asr") warn = nextTime - (yellow + 30) * MIN;
		else warn = nextTime - 30 * MIN;
		const end =
			p.name === "Fajr" && p.sunrise
				? p.sunrise
				: p.name === "Asr"
					? new Date(nextTime - yellow * MIN)
				: p.name === "Isha" && k > 0
					? new Date(midnight(raw[k - 1].time, raw[k + 1].time))
					: raw[k + 1].time;
		out.push({ name: p.name, time: p.time, warnAt: new Date(Math.max(warn, p.time.getTime())), endAt: end });
	}
	out.push({ ...raw[raw.length - 1], warnAt: raw[raw.length - 1].time, endAt: raw[raw.length - 1].time });
	return out;
}

// Minutes before Maghrib when the sun turns yellow. Default 20; set in the key settings (0–90).
function yellowMinutes(v?: string): number {
	const n = parseInt(v ?? "", 10);
	return isFinite(n) && n >= 0 && n <= 90 ? n : 20;
}

// Islamic midnight: halfway between Maghrib and the next Fajr.
function midnight(maghrib: Date, nextFajr: Date): number {
	return (maghrib.getTime() + nextFajr.getTime()) / 2;
}

// Countdown shown under the name while blinking: "27 min", "1h 05m". Empty once the time has ended.
function timeLeft(ms: number): string {
	if (ms <= 0) return "";
	const mins = Math.ceil(ms / MIN);
	if (mins < 60) return `${mins} min`;
	return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
}

// ---------- Location ----------

async function resolveLocation(btn: Btn, settings: Settings): Promise<Location> {
	// 1) Coordinates typed by the user win.
	const mLat = parseFloat(settings.manualLat ?? "");
	const mLng = parseFloat(settings.manualLng ?? "");
	if (isFinite(mLat) && isFinite(mLng) && Math.abs(mLat) <= 90 && Math.abs(mLng) <= 180) {
		return { lat: mLat, lng: mLng, tz: settings.tz, cc: settings.cc };
	}

	const city = settings.city?.trim() || "Dhahran";
	const country = settings.country?.trim() || "Saudi Arabia";
	const key = `${city}|${country}`.toLowerCase();

	// 2) Location saved in the key settings (survives restarts, works offline).
	if (settings.geoKey === key && typeof settings.lat === "number" && typeof settings.lng === "number") {
		return { lat: settings.lat, lng: settings.lng, tz: settings.tz, cc: settings.cc };
	}

	// 3) Saved in memory from an earlier lookup.
	const mem = geoCache.get(key);
	if (mem) return mem;

	// 4) Look the city up once, then save it.
	await draw(btn, "جاري\nالتحميل", "gray");
	const loc = await geocode(city, country);
	geoCache.set(key, loc);
	Object.assign(settings, { lat: loc.lat, lng: loc.lng, tz: loc.tz, cc: loc.cc, geoKey: key });
	await btn.setSettings(settings);
	return loc;
}

async function geocode(city: string, country: string): Promise<Location> {
	const url =
		"https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=" +
		encodeURIComponent(city);
	const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
	if (!res.ok) throw new Error(`Geocoding HTTP ${res.status}`);
	const json: any = await res.json();
	const results: any[] = Array.isArray(json?.results) ? json.results : [];
	if (results.length === 0) throw new CityNotFound();

	const c = country.toLowerCase();
	const name = (r: any) => String(r.country ?? "").toLowerCase();
	const code = (r: any) => String(r.country_code ?? "").toLowerCase();
	const best =
		results.find((r) => name(r) === c || code(r) === c) ??
		results.find((r) => name(r) !== "" && (name(r).includes(c) || c.includes(name(r)))) ??
		results[0];

	return {
		lat: Number(best.latitude),
		lng: Number(best.longitude),
		tz: typeof best.timezone === "string" ? best.timezone : undefined,
		cc: typeof best.country_code === "string" ? best.country_code.toUpperCase() : undefined,
	};
}

// ---------- Calculation method ----------

const METHODS: Record<string, () => CalculationParameters> = {
	UmmAlQura: () => CalculationMethod.UmmAlQura(),
	MuslimWorldLeague: () => CalculationMethod.MuslimWorldLeague(),
	Egyptian: () => CalculationMethod.Egyptian(),
	Karachi: () => CalculationMethod.Karachi(),
	Dubai: () => CalculationMethod.Dubai(),
	Qatar: () => CalculationMethod.Qatar(),
	Kuwait: () => CalculationMethod.Kuwait(),
	Turkey: () => CalculationMethod.Turkey(),
	Singapore: () => CalculationMethod.Singapore(),
	NorthAmerica: () => CalculationMethod.NorthAmerica(),
	MoonsightingCommittee: () => CalculationMethod.MoonsightingCommittee(),
	Tehran: () => CalculationMethod.Tehran(),
};

const AUTO_BY_COUNTRY: Record<string, string> = {
	SA: "UmmAlQura",
	AE: "Dubai",
	QA: "Qatar",
	KW: "Kuwait",
	EG: "Egyptian",
	PK: "Karachi",
	TR: "Turkey",
	SG: "Singapore",
	MY: "Singapore",
	ID: "Singapore",
	US: "NorthAmerica",
	CA: "NorthAmerica",
	IR: "Tehran",
};

function methodParams(method: string | undefined, cc?: string): CalculationParameters {
	const chosen =
		method && method !== "auto" && METHODS[method] ? method : AUTO_BY_COUNTRY[cc ?? ""] ?? "MuslimWorldLeague";
	return METHODS[chosen]();
}

function formatTime(t: Date, tz?: string): string {
	try {
		return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(t);
	} catch {
		return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
	}
}

// ---------- Drawing ----------

// If a line is likely wider than the key, squeeze it to a fixed width so it never touches the edges.
function fit(text: string, size: number, maxWidth = 112): string {
	const estimated = text.length * size * 0.62;
	return estimated > maxWidth ? ` textLength="${maxWidth}" lengthAdjust="spacingAndGlyphs"` : "";
}

async function draw(btn: Btn, text: string, color: "green" | "red" | "dark" | "gray"): Promise<void> {
	const colors = {
		green: ["#4ade80", "#14532d"],
		red: ["#f87171", "#7f1d1d"],
		dark: ["#3f0a0a", "#1a0303"], // the "off" frame of the blinking red
		gray: ["#374151", "#111827"],
	}[color];
	const border = color === "gray" ? "rgba(255,255,255,0.1)" : "rgba(255,255,255,0.25)";
	const lines = text.split("\n");

	const nameSize = lines[0].length > 6 ? 28 : 38;
	const nameWeight = lines[0].length > 6 ? 700 : 900;

	const watermark = `
	<g transform="translate(32, 25) scale(0.55)" opacity="0.12" fill="#ffffff">
		<path d="M72,0 C52,0 36,16 36,36 C36,43 38,49 41,55 C48,46 59,40 72,40 C85,40 96,46 103,55 C106,49 108,43 108,36 C108,16 92,0 72,0 Z M72,20 L76,28 L85,28 L78,34 L80,43 L72,38 L64,43 L66,34 L59,28 L68,28 L72,20 Z" />
		<path d="M72,60 C40,60 15,85 15,110 L129,110 C129,85 104,60 72,60 Z M72,50 L74,60 L70,60 Z M25,115 L119,115 L119,125 L25,125 Z M10,130 L134,130 L134,144 L10,144 Z" />
	</g>`;

	const textSvg =
		lines.length === 1
			? `<text x="72" y="72" font-family="Arial, sans-serif" font-size="${nameSize}" font-weight="${nameWeight}" fill="white" text-anchor="middle" dominant-baseline="middle" filter="url(#shadow)"${fit(lines[0], nameSize)}>${lines[0]}</text>`
			: `<text x="72" y="52" font-family="Arial, sans-serif" font-size="${nameSize}" font-weight="${nameWeight}" fill="white" text-anchor="middle" dominant-baseline="middle" filter="url(#shadow)"${fit(lines[0], nameSize)}>${lines[0]}</text>
			   <text x="72" y="102" font-family="Arial, sans-serif" font-size="28" font-weight="600" fill="#f3f4f6" text-anchor="middle" dominant-baseline="middle" filter="url(#shadow)"${fit(lines[1], 28)}>${lines[1]}</text>`;

	const svg = `<svg width="144" height="144" xmlns="http://www.w3.org/2000/svg">
		<defs>
			<filter id="shadow"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-opacity="0.8"/></filter>
			<linearGradient id="bg" x1="0%" y1="0%" x2="0%" y2="100%">
				<stop offset="0%" stop-color="${colors[0]}"/><stop offset="100%" stop-color="${colors[1]}"/>
			</linearGradient>
		</defs>
		<rect width="144" height="144" fill="url(#bg)"/>
		${watermark}
		<rect x="4" y="4" width="136" height="136" rx="22" ry="22" fill="none" stroke="${border}" stroke-width="2"/>
		${textSvg}
	</svg>`;

	if (btn.isKey()) {
		await btn.setImage("data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"));
	}
}
