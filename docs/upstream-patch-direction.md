# Upstream Patch Direction

The durable fix belongs at the session JSON I/O boundary. The writer should keep
binary payloads out of JSONL, the reader should lazy-load or elide oversized
events, and the IPC/stdout layer should enforce hard payload caps.

The snippets below are intended as implementation direction. They are not copied
from Codex source.

## 1. Writer: externalize image payloads before JSONL append

```ts
type ArtifactRef = {
  type: "artifact_ref";
  artifact_id: string;
  path: string;
  mime: string;
  bytes: number;
  sha256: string;
};

const DATA_URL_IMAGE =
  /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i;

async function externalizeSessionString(
  value: string,
  artifactStore: ArtifactStore,
): Promise<string | ArtifactRef> {
  const match = value.match(DATA_URL_IMAGE);
  if (!match) return value;

  const mime = match[1].toLowerCase().replace("image/jpg", "image/jpeg");
  const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  const artifact = await artifactStore.put(bytes, { mime });

  return {
    type: "artifact_ref",
    artifact_id: artifact.id,
    path: artifact.path,
    mime,
    bytes: bytes.byteLength,
    sha256: artifact.sha256,
  };
}
```

For open-ended event objects, apply the transform recursively only to known
image/blob fields or to values positively identified as image bytes. Avoid
generic "large string" truncation because prompts and text outputs are valuable
context.

## 2. Reader: bounded event parsing and lazy artifact loading

```ts
const MAX_EVENT_BYTES = 2 * 1024 * 1024;

type LoadedSessionEvent =
  | { kind: "event"; value: unknown }
  | { kind: "elided_event"; bytes: number; reason: string; artifact?: ArtifactRef };

function parseSessionLineBounded(line: string): LoadedSessionEvent {
  const bytes = Buffer.byteLength(line, "utf8");
  if (bytes > MAX_EVENT_BYTES) {
    return {
      kind: "elided_event",
      bytes,
      reason: "session event exceeds JSON reader byte cap",
    };
  }

  return { kind: "event", value: JSON.parse(line) };
}
```

The reader should stream JSONL records and paginate old history. It should not
load the entire transcript or all image payloads into one string.

The session list should remain backed by a compact index so that old
conversations stay visible in the GUI without requiring the app to read or parse
entire large JSONL transcripts during startup.

## 3. Renderer compatibility: do not decode artifact refs as base64

```ts
function renderImageGenerationResult(result: unknown) {
  if (typeof result === "string" && result.startsWith("codex-artifact://")) {
    return renderArtifactPlaceholder(result);
  }

  if (isArtifactRef(result)) {
    return renderLazyArtifact(result);
  }

  if (typeof result === "string") {
    return renderBase64Image(result);
  }

  return renderUnavailableImage();
}
```

This avoids the compatibility failure where `image_generation_end.payload.result`
is replaced with an artifact URI but the current renderer still treats it as raw
base64 and throws `Invalid image generation result base64`.

## 4. IPC/stdout hard cap

```ts
const MAX_IPC_JSON_BYTES = 8 * 1024 * 1024;

function writeJsonBounded(channel: IpcChannel, message: unknown) {
  const json = JSON.stringify(message);
  const bytes = Buffer.byteLength(json, "utf8");

  if (bytes > MAX_IPC_JSON_BYTES) {
    channel.write(JSON.stringify({
      type: "payload_elided",
      bytes,
      reason: "IPC payload exceeds byte cap",
    }));
    return;
  }

  channel.write(json);
}
```

This protects the main process even if a legacy session or tool response still
contains an oversized payload.

## 5. Legacy migration

```ts
async function migrateLegacySessionJsonl(path: string, artifactStore: ArtifactStore) {
  const backup = await createBackup(path);
  const output = await createTempOutput(path);

  for await (const line of readLines(path)) {
    const event = JSON.parse(line);
    const migrated = await externalizeImageFields(event, artifactStore);
    await output.write(JSON.stringify(migrated) + "\n");
  }

  await replaceAtomically(output.path, path);
  return { backup };
}
```

Migration should be idempotent and should preserve a backup. The migration report
should include original bytes, new bytes, image count, artifact bytes, parse
errors, and backup path.
