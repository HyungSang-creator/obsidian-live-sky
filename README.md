# Live Sky for Obsidian

Light snow or rain falling over your notes. It can follow the real weather where you live.

The Obsidian sibling of [live-sky](https://github.com/HyungSang-creator/live-sky), a backdrop for Claude Code.

- **Snow**: small slips of snow on the wind.
- **Rain**: thin, quiet streaks.
- **Weather** (default): shows snow or rain only while it is really falling in your city. On a clear day it draws nothing.
- **Black background**: in dark mode, Obsidian turns near-black (`#191919`) while the backdrop is on. You can turn this off.

It never blocks a click (except in Playful mode, below), and it stops drawing while the window is hidden.

![Snow falling over a note](images/snow.gif)

![Rain falling over a note](images/rain.gif)

## Playful mode

Off by default, for computers only. Turn it on in **Settings → Live Sky**, or with the **Playful mode on/off** command.

**Snow** piles up along the bottom of your notes. Press the snow and drag to roll a ball, then stack two or three into a snowman. It watches your pointer.

![Rolling snowballs into a snowman that watches the pointer](images/play-snow.gif)

**Rain** fills a pool with a paper boat. Hold the water to open an umbrella, and drag it onto the boat to set it there. You can pick up the boat, too.

![Opening an umbrella and setting it in a paper boat](images/play-rain.gif)

While it is on, a press on the snow or just above the water plays instead of reaching the note. Everywhere else, clicks work as usual.

*The pictures on this page are simulated: drawn with the plugin's own code over a sample page, not Obsidian itself.*

## Install

In Obsidian, open **Settings → Community plugins → Browse** and search for **Live Sky**.

If it isn't there yet, add it by hand:

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/HyungSang-creator/obsidian-live-sky/releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/snow-rain-sky/`.
3. Restart Obsidian and turn on **Live Sky** in **Settings → Community plugins**.

## Use

Open the command palette (`Cmd/Ctrl + P`) and search for "Live Sky":

| Command | What it does |
| --- | --- |
| Snow on/off | Snow, whatever the weather |
| Rain on/off | Rain, whatever the weather |
| Weather on/off | Follow the real weather |
| Playful mode on/off | A snowman to build, a paper boat and an umbrella |

Set your city, the strength and the black background in **Settings → Live Sky**. The city starts as Seoul. Menus are in English, or in Korean if Obsidian is.

## Privacy

In Weather mode the plugin asks [Open-Meteo](https://open-meteo.com/) for the weather every 10 minutes, sending your city's position rounded to about a kilometer. When you change the city, its name is sent to look it up. Nothing else leaves your computer, and Snow and Rain send nothing.

## Good to know

- Made and tested on a Mac. It has not been tested on phones.
- It shows in Obsidian's main window, not in notes popped out into their own.
- The weather is [data by Open-Meteo.com](https://open-meteo.com/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its free service is for non-commercial use.
- The snow is inspired by Claude's own snow theme and was made from scratch.

Not affiliated with Obsidian or Anthropic. MIT license.
