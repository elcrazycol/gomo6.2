import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const source = resolve(root, "apps/web/public/webapp-sdk.js");
const target = resolve(here, "../dist/webapp-sdk.js");
if (!existsSync(source)) {
  console.warn("[bot-sdk] webapp-sdk.js source not found, skipping copy:", source);
} else {
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}
