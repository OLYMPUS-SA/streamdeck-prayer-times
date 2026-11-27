# Prayer Times for Stream Deck

Never miss a prayer again. **Prayer Times** shows the next prayer and its time right on a Stream Deck key, turns red when the adhan arrives, and blinks red as the prayer time runs out, until you press it.

![Never Miss a Prayer](docs/never-miss-a-prayer.png)

## Features

- Shows the upcoming prayer (Fajr, Dhuhr, Asr, Maghrib, Isha) and its time on a green key.
- Turns **red** when the adhan arrives and stays red until you press the key.
- **Blinks red** as the prayer time runs out:

  | Prayer | Starts blinking |
  |---|---|
  | Fajr | 30 minutes before sunrise |
  | Asr | 1 hour before Maghrib |
  | Isha | From Islamic midnight (halfway between Maghrib and Fajr) |
  | Dhuhr, Maghrib | 30 minutes before the next adhan |

- Press the key once you have prayed, and it turns green again with the next prayer.
- Works anywhere in the world, and keeps working offline after the first setup.
- Calculation method is picked automatically by country (for example, Umm Al-Qura in Saudi Arabia), or you can choose one yourself.

## Install

- **Elgato Marketplace:** search for **Prayer Times** in Stream Deck, or [open it on the Elgato Marketplace](https://marketplace.elgato.com/product/prayer-times-c6042df0-cafb-4cc1-97d2-7a25fe61c987)
- **Manual:** download the latest `.streamDeckPlugin` file from [Releases](../../releases) and double-click it.

Requires Stream Deck 7.1 or later on Windows 10 or later.

## Setup

Drag **Prayer Times** onto a key, then fill in the key settings:

| Setting | Description |
|---|---|
| Country | Your country, for example `Saudi Arabia` |
| City | Your city, for example `Dhahran` |
| Method | `Automatic (by country)` or a specific calculation method |
| Latitude / Longitude | Optional. Exact coordinates override the city lookup |

## Privacy

Prayer times are calculated locally on your computer using the [adhan](https://github.com/batoulapps/adhan-js) library. The plugin looks up your city only once using the free [Open-Meteo geocoding API](https://open-meteo.com/), sending just the city name, then saves the coordinates in the key settings. It does not collect or store any personal data.

## Build from source

Requires [Node.js](https://nodejs.org/) 20 or later and the [Elgato CLI](https://docs.elgato.com/streamdeck/cli/intro).

```bash
npm install
npm run build
streamdeck link me.alsaiari.prayertimes.sdPlugin
```

To create an installable file:

```bash
streamdeck pack me.alsaiari.prayertimes.sdPlugin
```

## Feedback

Found a bug or have an idea? [Open an issue](../../issues), or reach me through [alsaiari.me](https://alsaiari.me).

## License

[MIT](LICENSE) Â© Hamed AlSaiari
