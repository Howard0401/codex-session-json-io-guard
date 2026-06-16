#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { finished } from "node:stream/promises";

const CODEX_HOME = process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME || ".", ".codex");
const DEFAULT_SESSION_ROOT = path.join(CODEX_HOME, "sessions");
const DEFAULT_BACKUP_ROOT = path.join(CODEX_HOME, "session_repair_backups");
const DEFAULT_PAYLOAD_ROOT = path.join(CODEX_HOME, "session_payloads");
const DEFAULT_STATE = path.join(CODEX_HOME, "session_jsonl_image_guard_state.json");
const DEFAULT_LOG = path.join(CODEX_HOME, "log", "session-jsonl-image-guard.log");
const DATA_URL_RE = /data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\r\n]+)/gi;

const defaults = {
  intervalMs: 60_000,
  minAgeMs: 900_000,
  minFileBytes: 20 * 1024 * 1024,
  minImageBytes: 16 * 1024,
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith("--")) {
      args._.push(item);
      continue;
    }
    const key = item.slice(2);
    if (key === "once" || key === "help") {
      args[key] = true;
      continue;
    }
    const value = argv[++i];
    if (value == null) throw new Error(`Missing value for --${key}`);
    args[key] = value;
  }
  return args;
}

function usage() {
  console.log([
    "Usage:",
    "  node codex-session-jsonl-image-guard.mjs [--once] [--root <sessions-dir>]",
    "  node codex-session-jsonl-image-guard.mjs repair <session.jsonl> [--source <original.jsonl>]",
    "",
    "Image-only Codex JSONL slimming. It externalizes image data URLs/raw image",
    "base64 into .codex/session_payloads and leaves prompts/text/tool context intact.",
    "",
    "Compatibility: image_generation_end.payload.result is not replaced with an",
    "artifact URI. It is rewritten into image_generation_result_elided so current",
    "Codex Desktop builds do not try to decode artifact URIs as base64.",
  ].join("\n"));
}

function nowStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function threadIdFromFile(file) {
  const match = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return match ? match[1] : crypto.createHash("sha256").update(file).digest("hex").slice(0, 16);
}

function sniffImage(buffer, fallbackMime) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString("ascii", 1, 4) === "PNG") {
    return { mime: "image/png", ext: "png" };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  if (buffer.length >= 6 && (buffer.toString("ascii", 0, 6) === "GIF87a" || buffer.toString("ascii", 0, 6) === "GIF89a")) {
    return { mime: "image/gif", ext: "gif" };
  }
  if (fallbackMime) {
    const ext = fallbackMime.includes("jpeg") || fallbackMime.includes("jpg") ? "jpg" : fallbackMime.split("/")[1] || "bin";
    return { mime: fallbackMime, ext };
  }
  return null;
}

function looksLikeRawImageBase64(value, minImageBytes) {
  const trimmed = value.trim();
  if (trimmed.length < minImageBytes) return false;
  return trimmed.startsWith("iVBORw0KGgo") ||
    trimmed.startsWith("/9j/") ||
    trimmed.startsWith("UklGR") ||
    trimmed.startsWith("R0lGOD");
}

async function ensureParent(file) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
}

function makeLogger(logPath) {
  return async function log(event, detail = {}) {
    const line = JSON.stringify({ ts: new Date().toISOString(), event, ...detail });
    console.log(line);
    await ensureParent(logPath);
    await fsp.appendFile(logPath, `${line}\n`, "utf8");
  };
}

async function loadState(statePath) {
  try {
    return JSON.parse(await fsp.readFile(statePath, "utf8"));
  } catch {
    return { files: {} };
  }
}

async function saveState(statePath, state) {
  await ensureParent(statePath);
  await fsp.writeFile(statePath, JSON.stringify(state, null, 2), "utf8");
}

async function* walkJsonlFiles(root) {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      yield* walkJsonlFiles(full);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl") && !entry.name.includes(".image-tmp-")) {
      yield full;
    }
  }
}

async function externalizeImage(buffer, fallbackMime, context, options, stats) {
  const info = sniffImage(buffer, fallbackMime);
  if (!info || buffer.length < options.minImageBytes) return null;

  const threadId = threadIdFromFile(context.destFile);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const rel = `${threadId}/${hash}.${info.ext}`;
  const artifactPath = path.join(options.payloadRoot, rel);
  await fsp.mkdir(path.dirname(artifactPath), { recursive: true });
  try {
    await fsp.writeFile(artifactPath, buffer, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  const ref = `codex-artifact://session-payloads/${rel.replaceAll("\\", "/")}`;
  const mapping = {
    session: context.destFile,
    source: context.sourceFile,
    line: context.line,
    key: context.key,
    ref,
    path: artifactPath,
    mime: info.mime,
    bytes: buffer.length,
    sha256: hash,
  };
  stats.externalizedImages++;
  stats.externalizedBytes += buffer.length;
  if (stats.examples.length < 20) stats.examples.push(mapping);
  stats.mappings.push(mapping);
  return ref;
}

async function transformString(value, context, options, stats) {
  if (value.startsWith("codex-artifact://session-payloads/")) return value;

  let changed = false;
  let out = "";
  let lastIndex = 0;
  DATA_URL_RE.lastIndex = 0;
  for (let match; (match = DATA_URL_RE.exec(value));) {
    const mime = `image/${match[1].toLowerCase().replace("jpg", "jpeg")}`;
    const base64 = match[2].replace(/\s+/g, "");
    const buffer = Buffer.from(base64, "base64");
    const ref = await externalizeImage(buffer, mime, context, options, stats);
    if (!ref) continue;
    out += value.slice(lastIndex, match.index) + ref;
    lastIndex = match.index + match[0].length;
    changed = true;
  }
  if (changed) {
    out += value.slice(lastIndex);
    stats.dataUrlReplacements++;
    return out;
  }

  if (looksLikeRawImageBase64(value, options.minImageBytes)) {
    const clean = value.trim().replace(/\s+/g, "");
    const buffer = Buffer.from(clean, "base64");
    const ref = await externalizeImage(buffer, null, context, options, stats);
    if (ref) {
      stats.rawImageBase64Replacements++;
      return ref;
    }
  }
  return value;
}

function artifactFromMapping(mapping) {
  if (!mapping) return null;
  return {
    artifact_id: mapping.sha256,
    ref: mapping.ref,
    path: mapping.path,
    mime: mapping.mime,
    size: mapping.bytes,
    sha256: mapping.sha256,
  };
}

function parseArtifactRef(ref, options) {
  const prefix = "codex-artifact://session-payloads/";
  if (typeof ref !== "string" || !ref.startsWith(prefix)) return null;
  const rel = ref.slice(prefix.length);
  const file = rel.split("/").pop() || rel;
  const dot = file.lastIndexOf(".");
  const sha256 = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot + 1).toLowerCase() : "bin";
  const mimeByExt = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
  };
  return {
    artifact_id: sha256,
    ref,
    path: path.join(options.payloadRoot, rel.replaceAll("/", path.sep)),
    mime: mimeByExt[ext] || "application/octet-stream",
    size: null,
    sha256,
  };
}

async function sanitizeImageGenerationEnd(record, context, options, stats) {
  const payload = record?.payload;
  if (!payload || payload.type !== "image_generation_end") return null;
  if (typeof payload.result !== "string") return null;

  const beforeMappings = stats.mappings.length;
  const replacement = await transformString(payload.result, { ...context, key: "payload.result" }, options, stats);
  const addedMappings = stats.mappings.slice(beforeMappings);
  const artifact = artifactFromMapping(addedMappings[0]) || parseArtifactRef(replacement, options);
  if (!artifact) return null;

  const { result, type, ...restPayload } = payload;
  stats.imageGenerationEventsElided++;
  return {
    ...record,
    payload: {
      ...restPayload,
      type: "image_generation_result_elided",
      original_type: "image_generation_end",
      artifact,
      result_elided: true,
      note: "Image result externalized by local JSONL image guard; current Codex Desktop does not render artifact refs for image_generation_end.payload.result.",
    },
  };
}

async function sanitizeValue(value, context, options, stats) {
  if (typeof value === "string") return transformString(value, context, options, stats);
  if (Array.isArray(value)) {
    const out = [];
    for (let i = 0; i < value.length; i++) {
      out.push(await sanitizeValue(value[i], { ...context, key: `${context.key}.${i}` }, options, stats));
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = await sanitizeValue(child, { ...context, key: context.key ? `${context.key}.${key}` : key }, options, stats);
    }
    return out;
  }
  return value;
}

async function sanitizeRecord(record, context, options, stats) {
  const imageGeneration = await sanitizeImageGenerationEnd(record, context, options, stats);
  if (imageGeneration) return imageGeneration;
  return sanitizeValue(record, context, options, stats);
}

async function appendMappings(options, mappings) {
  if (mappings.length === 0) return;
  for (const mapping of mappings) {
    const threadId = threadIdFromFile(mapping.session);
    const mapPath = path.join(options.payloadRoot, threadId, "payload-map.jsonl");
    await fsp.appendFile(mapPath, `${JSON.stringify(mapping)}\n`, "utf8");
  }
}

async function* readJsonlLines(file) {
  let carry = "";
  for await (const chunk of fs.createReadStream(file, { encoding: "utf8", highWaterMark: 64 * 1024 * 1024 })) {
    carry += chunk;
    while (true) {
      const index = carry.indexOf("\n");
      if (index === -1) break;
      let line = carry.slice(0, index);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      yield line;
      carry = carry.slice(index + 1);
    }
  }
  if (carry.length > 0) {
    if (carry.endsWith("\r")) carry = carry.slice(0, -1);
    yield carry;
  }
}

async function slimFile(destFile, sourceFile, options, log) {
  const sourceStat = await fsp.stat(sourceFile);
  const temp = `${destFile}.image-tmp-${Date.now()}`;
  const stats = {
    sourceFile,
    destFile,
    originalBytes: sourceStat.size,
    sanitizedBytes: 0,
    lines: 0,
    parseErrors: 0,
    dataUrlReplacements: 0,
    rawImageBase64Replacements: 0,
    imageGenerationEventsElided: 0,
    externalizedImages: 0,
    externalizedBytes: 0,
    examples: [],
    mappings: [],
  };

  const output = fs.createWriteStream(temp, { encoding: "utf8" });

  for await (const line of readJsonlLines(sourceFile)) {
    stats.lines++;
    if (!line.trim()) {
      output.write("\n");
      continue;
    }
    try {
      const parsed = JSON.parse(line);
      const sanitized = await sanitizeRecord(parsed, {
        sourceFile,
        destFile,
        line: stats.lines,
        key: "",
      }, options, stats);
      output.write(`${JSON.stringify(sanitized)}\n`);
    } catch (error) {
      stats.parseErrors++;
      output.write(`${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: "event_msg",
        payload: {
          type: "session_jsonl_image_guard_parse_error",
          message: String(error),
          original_line: stats.lines,
          note: "Original line preserved in source/backup transcript.",
        },
      })}\n`);
    }
  }
  output.end();
  await finished(output);
  stats.sanitizedBytes = (await fsp.stat(temp)).size;

  if (stats.parseErrors > 0) {
    await fsp.rm(temp, { force: true });
    await log("skip_parse_errors", { destFile, sourceFile, parseErrors: stats.parseErrors });
    return { action: "skip_parse_errors", stats };
  }

  const replacements = stats.dataUrlReplacements + stats.rawImageBase64Replacements + stats.imageGenerationEventsElided;
  if (replacements === 0 && sourceFile === destFile) {
    await fsp.rm(temp, { force: true });
    return { action: "clean", stats };
  }

  const backupDir = path.join(options.backupRoot, `${nowStamp()}-${path.basename(destFile, ".jsonl")}-pre-image-only`);
  const backupCurrent = path.join(backupDir, path.basename(destFile).replace(/\.jsonl$/, ".before-image-only.jsonl"));
  const reportPath = path.join(backupDir, "repair-report.json");
  await fsp.mkdir(backupDir, { recursive: true });
  if (fs.existsSync(destFile)) {
    await fsp.rename(destFile, backupCurrent);
  }
  await fsp.rename(temp, destFile);
  await appendMappings(options, stats.mappings);
  const report = {
    ...stats,
    mappings: stats.mappings.slice(0, 200),
    mappingCount: stats.mappings.length,
    backupCurrent,
    reportPath,
    completedAt: new Date().toISOString(),
  };
  await fsp.writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
  await log("image_slimmed", {
    destFile,
    sourceFile,
    originalMB: +(stats.originalBytes / 1024 / 1024).toFixed(2),
    sanitizedMB: +(stats.sanitizedBytes / 1024 / 1024).toFixed(2),
    externalizedImages: stats.externalizedImages,
    externalizedMB: +(stats.externalizedBytes / 1024 / 1024).toFixed(2),
    imageGenerationEventsElided: stats.imageGenerationEventsElided,
    backupCurrent,
  });
  return { action: "image_slimmed", stats: report };
}

async function pass(options, state, log) {
  let seen = 0;
  let checked = 0;
  let slimmed = 0;
  const now = Date.now();
  for await (const file of walkJsonlFiles(options.root)) {
    seen++;
    let stat;
    try {
      stat = await fsp.stat(file);
    } catch {
      continue;
    }
    if (stat.size < options.minFileBytes) continue;
    if (now - stat.mtimeMs < options.minAgeMs) continue;
    const key = file.toLowerCase();
    const previous = state.files[key];
    if (previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) continue;
    checked++;
    try {
      const result = await slimFile(file, file, options, log);
      const nextStat = await fsp.stat(file);
      state.files[key] = {
        size: nextStat.size,
        mtimeMs: nextStat.mtimeMs,
        lastCheckedAt: new Date().toISOString(),
        lastAction: result.action,
      };
      if (result.action === "image_slimmed") slimmed++;
    } catch (error) {
      state.files[key] = {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        lastCheckedAt: new Date().toISOString(),
        lastAction: "error",
        error: String(error),
      };
      await log("error", { file, error: String(error.stack || error) });
    }
  }
  await saveState(options.statePath, state);
  await log("pass_complete", { seen, checked, slimmed });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const options = {
    root: path.resolve(args.root || DEFAULT_SESSION_ROOT),
    backupRoot: path.resolve(args["backup-root"] || DEFAULT_BACKUP_ROOT),
    payloadRoot: path.resolve(args["payload-root"] || DEFAULT_PAYLOAD_ROOT),
    statePath: path.resolve(args.state || DEFAULT_STATE),
    logPath: path.resolve(args.log || DEFAULT_LOG),
    intervalMs: Number(args["interval-sec"] || defaults.intervalMs / 1000) * 1000,
    minAgeMs: Number(args["min-age-sec"] || defaults.minAgeMs / 1000) * 1000,
    minFileBytes: Number(args["min-file-mb"] || defaults.minFileBytes / 1024 / 1024) * 1024 * 1024,
    minImageBytes: Number(args["min-image-kb"] || defaults.minImageBytes / 1024) * 1024,
  };
  const log = makeLogger(options.logPath);

  if (args._[0] === "repair") {
    const destFile = args._[1] ? path.resolve(args._[1]) : null;
    if (!destFile) {
      usage();
      process.exit(2);
    }
    const sourceFile = path.resolve(args.source || destFile);
    await slimFile(destFile, sourceFile, options, log);
    return;
  }

  const state = await loadState(options.statePath);
  await log("image_guard_start", {
    root: options.root,
    payloadRoot: options.payloadRoot,
    intervalSec: options.intervalMs / 1000,
    minAgeSec: options.minAgeMs / 1000,
    minFileMB: options.minFileBytes / 1024 / 1024,
    once: Boolean(args.once),
  });
  await pass(options, state, log);
  if (args.once) return;
  setInterval(() => {
    pass(options, state, log).catch((error) => log("pass_error", { error: String(error.stack || error) }));
  }, options.intervalMs);
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exit(1);
});
