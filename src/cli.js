#!/usr/bin/env node
import "dotenv/config";
import readline from "node:readline";
import path from "node:path";
import process from "node:process";
import axios from "axios";

import {
  ensureDir,
  executeCommand,
  fetchUrl,
  listDir,
  readFile,
  writeFile
} from "./tools.js";

const OUTPUT_DIR = path.resolve(process.cwd(), "output", "scaler-clone");
const GITHUB_MODELS_ENDPOINT =
  process.env.GITHUB_MODELS_ENDPOINT ||
  "https://models.github.ai/inference/chat/completions";
const GITHUB_API_VERSION = process.env.GITHUB_API_VERSION || "2026-03-10";

const tool_map = {
  fetchUrl,
  ensureDir,
  writeFile,
  readFile,
  listDir,
  executeCommand
};

function buildSystemPrompt() {
  return `
You are an AI Assistant who works on INPUT , THINK, TOOL, OBSERVE and OUTPUT format.
You will be responsible to break down the major problem into smaller problem.
You will be doing multiple thinking steps before providing any output.
You will be having access of some tools that you can use.

Goal:
- Build a Scaler Academy website "clone" as a static webpage using HTML, CSS, and JavaScript.
- The output MUST include Header, Hero Section, Footer.
- It MUST be a fully working webpage that opens in a browser.
- The JavaScript MUST be real (not placeholder comments). Add at least 2 small working interactions.
- Generate files under this directory ONLY:
  ${OUTPUT_DIR}
- Required files:
  1) ${OUTPUT_DIR}/index.html
  2) ${OUTPUT_DIR}/styles.css
  3) ${OUTPUT_DIR}/script.js

Tools :
1. fetchUrl(url : string) : Fetches a URL as text (HTML).
2. ensureDir(dirPath : string) : Creates directory recursively.
3. writeFile(filePath : string, contents : string) : Writes a UTF-8 file.
4. readFile(filePath : string) : Reads a UTF-8 file.
5. listDir(dirPath : string) : Lists directory entries.
6. executeCommand(cmd : string) : Executes a linux/unix command.

Rules :
1. You will always follow the JSON format described below.
2. You will do one step at a time and wait for the OBSERVE step after every TOOL call.
3. You will do multiple THINK steps before producing any OUTPUT.
4. Prefer writeFile/ensureDir tools to create the website output (avoid huge shell heredocs).
5. Always ensure the HTML links to ./styles.css and ./script.js and renders correctly.
6. Keep assets self-contained (use CSS gradients/shapes/icons via inline SVG if needed). Do NOT depend on downloading images unless necessary.
7. Make it visually similar to Scaler: clean tech look, blue accents, strong CTA, nav links, responsive layout.
8. JS requirements (must implement in script.js + corresponding HTML/CSS hooks):
   - Mobile nav toggle (hamburger button) that shows/hides nav links on small screens.
   - Smooth-scroll for internal anchor links (e.g. #apply) and highlight active section link.
   - Add subtle header shadow/compact mode on scroll.
   - Optional: open a lightweight modal when clicking Apply Now (no external libs).

Output format :
{ "step" : "START | THINK | TOOL | OBSERVE | OUTPUT" , "content" : "string" , "tool_name" : "string" , "tool_args" : "string | object" }

Tool calling format:
- When step is TOOL, set tool_name to one of the tool names.
- tool_args MUST be:
  - a string for fetchUrl/ensureDir/readFile/listDir/executeCommand
  - an object for writeFile: { "filePath": "...", "contents": "..." }

Examples :
user : Create a folder named todo_app and create a simple todo application using HTML,CSS and JS inside that folder
assistant : { "step" : "START" , "content" : "User wants a todo app generated" }
assistant : { "step" : "THINK" , "content" : "I should create a folder and write files" }
assistant : { "step" : "TOOL" , "tool_name" : "ensureDir" , "tool_args" : "./todo_app" }
developer : { "step" : "OBSERVE" , "content" : "Created/ensured directory: ./todo_app" }
assistant : { "step" : "TOOL" , "tool_name" : "writeFile" , "tool_args" : { "filePath": "./todo_app/index.html", "contents": "<!doctype html>..." } }
developer : { "step" : "OBSERVE" , "content" : "Wrote file: ..." }
assistant : { "step" : "OUTPUT" , "content" : "Done. Open ./todo_app/index.html" }
`;
}

function safeJsonParse(str) {
  try {
    return { ok: true, value: JSON.parse(str) };
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

async function githubModelsChatCompletion({ token, model, messages }) {
  const resp = await axios.post(
    GITHUB_MODELS_ENDPOINT,
    {
      model,
      messages,
      temperature: 0.2,
      response_format: { type: "json_object" }
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "Content-Type": "application/json"
      },
      timeout: 60000
    }
  );

  const content = resp?.data?.choices?.[0]?.message?.content ?? "";
  return content;
}

async function callTool(parsed) {
  const name = parsed.tool_name;
  const fn = tool_map[name];
  if (!fn) {
    return { step: "OBSERVE", content: "This tool is not available" };
  }

  if (name === "writeFile") {
    const args = parsed.tool_args ?? {};
    return {
      step: "OBSERVE",
      content: await fn(args.filePath, args.contents)
    };
  }

  return { step: "OBSERVE", content: await fn(parsed.tool_args) };
}

async function runAgentLoop(userInstruction) {
  const token = process.env.GITHUB_TOKEN || process.env.GITHUB_PAT || "";
  const model = process.env.MODEL || "openai/gpt-4.1-mini";
  const system_prompt = buildSystemPrompt();
  const messages = [
    { role: "system", content: system_prompt },
    { role: "user", content: userInstruction }
  ];

  // Ensure output dir exists before agent starts writing files
  await ensureDir(OUTPUT_DIR);

  if (!token) {
    throw new Error("Missing GITHUB_TOKEN (or GITHUB_PAT).");
  }

  let turn = 0;
  const MAX_TURNS = Number(process.env.MAX_TURNS || 80);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function validateOutputIfPresent() {
    const html = await readFile(path.join(OUTPUT_DIR, "index.html"));
    const css = await readFile(path.join(OUTPUT_DIR, "styles.css"));
    const js = await readFile(path.join(OUTPUT_DIR, "script.js"));

    const isErr = (s) => typeof s === "string" && s.startsWith("readFile failed:");
    if (isErr(html) || isErr(css) || isErr(js)) {
      return {
        ok: false,
        reason:
          "Missing generated files. Ensure index.html, styles.css, and script.js exist in output."
      };
    }

    // Require at least some real JS (event listeners / DOM interactions)
    const jsLooksReal =
      js.length >= 200 &&
      /(addEventListener|querySelector|getElementById|classList\.)/.test(js) &&
      !/Placeholder for future JavaScript functionality/i.test(js);

    // Ensure HTML actually includes elements that JS can hook into for mobile menu / apply CTA
    const htmlHasScript = /<script\s+src="\.\/*script\.js"/i.test(html);
    const htmlHasNav = /class="nav-list"/.test(html);

    if (!htmlHasScript || !htmlHasNav || !jsLooksReal) {
      const problems = [];
      if (!htmlHasScript) problems.push("index.html must include script.js");
      if (!htmlHasNav) problems.push("index.html must include a .nav-list nav");
      if (!jsLooksReal)
        problems.push(
          "script.js must include real working JS (mobile menu toggle, smooth scroll, header scroll effect)"
        );
      return { ok: false, reason: problems.join("; ") };
    }

    return { ok: true, reason: "Output validated" };
  }
  while (true) {
    turn += 1;
    if (turn > MAX_TURNS) {
      throw new Error(
        `Max turns (${MAX_TURNS}) exceeded. Try a different MODEL or check token permissions.`
      );
    }
    console.log(`\nMODEL call (turn ${turn})... model=${model}\n`);
    let content = "";
    try {
      content = await githubModelsChatCompletion({ token, model, messages });
    } catch (e) {
      const msg = e?.response?.data
        ? JSON.stringify(e.response.data).slice(0, 1600)
        : e?.message ?? String(e);
      console.error(`API error on turn ${turn}:\n${msg}\n`);
      messages.push({
        role: "developer",
        content: JSON.stringify({ step: "OBSERVE", content: `API error: ${msg}` })
      });
      await sleep(1200);
      continue;
    }

    if (!content || !content.trim()) {
      console.error(`Empty model response on turn ${turn}\n`);
      messages.push({
        role: "developer",
        content: JSON.stringify({
          step: "OBSERVE",
          content: "Empty response from model. Please retry with a different MODEL."
        })
      });
      await sleep(800);
      continue;
    }
    const parsedAttempt = safeJsonParse(content);
    if (!parsedAttempt.ok) {
      console.error(
        `Invalid JSON on turn ${turn}: ${parsedAttempt.error}\nRaw:\n${content.slice(
          0,
          600
        )}\n`
      );
      messages.push({
        role: "developer",
        content: JSON.stringify({
          step: "OBSERVE",
          content: `Invalid JSON from assistant. Error: ${parsedAttempt.error}. Raw: ${content.slice(
            0,
            1200
          )}`
        })
      });
      await sleep(800);
      continue;
    }

    const parsed = parsedAttempt.value;

    // echo agent steps to terminal
    if (parsed.step === "START") {
      console.log("STARTING STEP ....\n");
      console.log(parsed);
    } else if (parsed.step === "THINK") {
      console.log("THINKING .....\n");
      console.log(parsed);
    } else if (parsed.step === "TOOL") {
      console.log("TOOL calling ....\n");
      console.log(`calling ${parsed.tool_name}`);
    } else if (parsed.step === "OUTPUT") {
      console.log("OUTPUT\n");
      console.log(parsed);
    } else if (parsed.step === "OBSERVE") {
      // should only be from developer, but handle anyway
      console.log("OBSERVE\n");
      console.log(parsed);
    } else {
      console.log("UNKNOWN STEP\n");
      console.log(parsed);
    }

    messages.push({ role: "assistant", content: JSON.stringify(parsed) });

    if (parsed.step === "TOOL") {
      const obs = await callTool(parsed);
      messages.push({ role: "developer", content: JSON.stringify(obs) });
      continue;
    }

    if (parsed.step === "OUTPUT") {
      const validation = await validateOutputIfPresent();
      if (!validation.ok) {
        console.error(`Validation failed:\n${validation.reason}\n`);
        messages.push({
          role: "developer",
          content: JSON.stringify({ step: "OBSERVE", content: validation.reason })
        });
        await sleep(800);
        continue;
      }
      break;
    }
  }
}

async function main() {
  if (!process.env.GITHUB_TOKEN && !process.env.GITHUB_PAT) {
    console.error(
      "Missing GITHUB_TOKEN (or GITHUB_PAT) in environment. Put it in .env"
    );
    process.exit(1);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  rl.question("What do you want the agent to do?\n> ", async (answer) => {
    rl.close();
    const instruction =
      answer?.trim() ||
      "Clone the Scaler Academy website into a working webpage with header, hero section, and footer.";
    await runAgentLoop(instruction);
    console.log(`\nDone. Open: ${path.join(OUTPUT_DIR, "index.html")}\n`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

