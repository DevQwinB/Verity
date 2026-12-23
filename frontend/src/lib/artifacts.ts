import { createArtifactCache } from "./artifact-cache";
import { backendGetOrNull } from "./server-api";
import type { Artifact } from "./types";

// On globalThis because the submission page and the artifact route are bundled
// separately, and a hash should be read once per server instance.
const shared = globalThis as typeof globalThis & {
  verityArtifacts?: (hash: string) => Promise<Buffer | null>;
};

/** Server-only. The verified content of a stored artifact, or null if there is none. */
export const loadArtifact = (shared.verityArtifacts ??= createArtifactCache(async (hash) => {
  const artifact = await backendGetOrNull<Artifact>(`/v1/artifacts/${hash}`);
  return artifact ? artifact.content_base64 : null;
}));
