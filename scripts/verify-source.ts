import assert from "node:assert/strict";
import catalog from "../src/bundled-catalog";

const [endpoint, ...extra] = Bun.argv.slice(2);
if (!endpoint || extra.length) throw new Error("Usage: verify-source.ts <url>");
const base = new URL(endpoint);
assert.equal(base.protocol, "https:");

async function request(path: string, status = 200, init?: RequestInit) {
  const response = await fetch(new URL(path, base), {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, status, `${init?.method ?? "GET"} ${path}`);
  return response;
}

async function verify() {
  const page = await request("/");
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    page.headers.get("content-security-policy") ?? "",
    /default-src 'none'/,
  );
  assert.ok((await page.text()).includes(base.origin));
  assert.equal(await (await request("/", 200, { method: "HEAD" })).text(), "");
  await request("/", 405, { method: "POST" });
  await request("/missing", 404);

  const info = await (await request("/information")).json();
  assert.equal(info.Data.SourceIdentifier, "CommanderTvis.ThinkRail.Nightly");
  assert.deepEqual(info.Data.ServerSupportedVersions, ["1.4.0"]);
  await request("/information", 400, { headers: { Version: "0.0.0" } });
  const search = await (
    await request("/manifestSearch", 200, {
      method: "POST",
      headers: { "Content-Type": "application/json", Version: "1.4.0" },
      body: "{}",
    })
  ).json();
  assert.deepEqual(
    search.Data.map(
      (pkg: { PackageIdentifier: string }) => pkg.PackageIdentifier,
    ).sort(),
    catalog.map((pkg) => pkg.PackageIdentifier).sort(),
  );
  for (const pkg of catalog) {
    const path = `/packageManifests/${encodeURIComponent(pkg.PackageIdentifier)}`;
    assert.deepEqual((await (await request(path)).json()).Data, pkg);
    await request(`${path}?Market=US`, 400);
  }
  await request("/manifestSearch", 405);
}

// The alias can serve the previous deployment for a few seconds after
// `vercel deploy` returns, so retry until the new catalog is live.
const deadline = Date.now() + 120_000;
for (let attempt = 1; ; attempt++) {
  try {
    await verify();
    break;
  } catch (error) {
    if (Date.now() >= deadline) throw error;
    console.warn(`Attempt ${attempt} failed; retrying in 10s`);
    await Bun.sleep(10_000);
  }
}
console.log(
  `Verified public source, static page, and ${catalog.length} manifests at ${base.origin}`,
);
