import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const repo = "https://github.com/jjongs2/ticket-runner";

// A link into this repository's main branch: a file under blob/ or a directory under
// tree/, and only the branch named main, not one whose name merely starts with it. An
// edit/main/ link is left alone, since edits are made on main whatever was deployed.
const mainLink = new RegExp(`${repo.replace(/[.]/g, "\\.")}/(blob|tree)/main(?![\\w.-])`, "g");

// A version's tag, as the tag workflow cuts it from package.json: v<major>.<minor>.<patch>,
// with any pre-release or build suffix npm allows.
const tagShape = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

/** Points every link into this repository's main branch at the tag instead. */
export function pinLinks(text: string, tag: string): string {
  return text.replace(mainLink, (_, kind: string) => `${repo}/${kind}/${tag}`);
}

/**
 * The tag a deploy build pins its links to, read from WIKI_TAG, or undefined for every
 * other build, which keeps its links on main. A value that is no version's tag fails the
 * build rather than publish links to nowhere.
 */
export function deployTag(env: Record<string, string | undefined>): string | undefined {
  const tag = env.WIKI_TAG;
  if (tag === undefined || tag === "") return undefined;
  if (!tagShape.test(tag)) throw new Error(`WIKI_TAG is ${JSON.stringify(tag)}, which is not a version's tag such as v1.2.3.`);
  return tag;
}

/**
 * Rewrites every file under dir that links into this repository's main branch, so the
 * HTML, the page chunks in-site navigation renders from and the site data inlined in
 * both all link the tag. A file that holds no such link, an image or a font among them,
 * is not touched.
 */
export function pinTree(dir: string, tag: string): void {
  const needle = Buffer.from(`${repo}/`);
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const bytes = readFileSync(file);
    if (!bytes.includes(needle)) continue;
    const text = bytes.toString("utf8");
    const pinned = pinLinks(text, tag);
    if (pinned !== text) writeFileSync(file, pinned);
  }
}
