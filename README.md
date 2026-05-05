# Website Cloner Agent (Assignment 02)

Conversational CLI agent that follows the **START → THINK → TOOL → OBSERVE → OUTPUT** loop and generates a Scaler Academy–style webpage (HTML/CSS/JS) with:

- Header
- Hero section
- Footer

## Setup

1. Install deps

```bash
npm install
```

2. Add env

Create a `.env` file:

```bash
GITHUB_TOKEN=your_github_pat_here
# optional
MODEL=openai/gpt-4.1
```

## Run

```bash
npm start
```

Then type an instruction like:

- `Clone the Scaler Academy website into a working webpage`

## Output

Generated files go to:

- `./output/scaler-clone/index.html`
- `./output/scaler-clone/styles.css`
- `./output/scaler-clone/script.js`

Open `index.html` in your browser.

