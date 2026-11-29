import { unstable_rethrow } from "next/navigation";
import { ARTIFACT_HASH } from "../../../../lib/artifact-cache";
import { loadArtifact } from "../../../../lib/artifacts";

/** The whole of an artifact, for the "Show all" link under a shortened
 * preview. It is anyone's upload served from this origin, so it is always plain
 * text that the browser may not sniff into something it would run. */
export async function GET(_request: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  if (!ARTIFACT_HASH.test(hash)) return plain("Not found.", 404);
  try {
    const content = await loadArtifact(hash);
    if (!content) return plain("Not stored on this deployment.", 404);
    return plain(new Uint8Array(content), 200, "public, max-age=31536000, immutable");
  } catch (err) {
    unstable_rethrow(err);
    console.error(`artifact ${hash} could not be loaded`, err);
    return plain("Could not be loaded.", 502);
  }
}

function plain(body: BodyInit, status: number, cacheControl = "no-store") {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": cacheControl,
    },
  });
}
