import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(ROOT, "src", "cli", "index.mjs");
const SKILLS_DIR = path.join(ROOT, "skills");

export function parseSkill(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;
  const fields = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([a-zA-Z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][-+]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.join(value.startsWith("|") ? "\n" : " ");
    }
    fields[kv[1]] = value.replace(/^["']|["']$/g, "");
  }
  return { name: fields.name, description: fields.description, body: match[2].trim() };
}

export function readSkills(dir = SKILLS_DIR) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const file = path.join(dir, entry.name, "SKILL.md");
      if (!fs.existsSync(file)) return null;
      const parsed = parseSkill(fs.readFileSync(file, "utf8"));
      if (!parsed?.description) return null;
      return {
        id: entry.name,
        name: parsed.name || entry.name,
        description: parsed.description,
        path: file,
        content: parsed.body,
      };
    })
    .filter(Boolean);
}

export const MCP_SERVER = {
  type: "local",
  command: ["node", CLI, "mcp"],
  environment: { OPEN_CAPTURE_ABSOLUTE_PATHS: "1" },
};

export default {
  id: "open-capture",

  async setup(ctx) {
    await ctx.mcp.transform((editor) => {
      editor.set("open-capture", structuredClone(MCP_SERVER));
    });
    const skills = readSkills();
    await ctx.skill.transform((editor) => {
      for (const skill of skills) editor.add(skill);
    });
  },
};
