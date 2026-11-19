import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Hono } from "hono";
import { createUiAssetRoutes } from "../index.ts";

test("built UI files have exact paths, content types, HEAD and known-resource method semantics", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "forge-ui-assets-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	await mkdir(join(directory, "assets"));
	const fixtures = [
		["index.html", "/", "text/html", '<div id="root"></div>'],
		["assets/index-A123.js", "/assets/index-A123.js", "text/javascript", "export {};"],
		["assets/index-A123.css", "/assets/index-A123.css", "text/css", "body { color: black; }"],
		["assets/emblem-A123.svg", "/assets/emblem-A123.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
		["assets/Mono-A123.woff2", "/assets/Mono-A123.woff2", "font/woff2", "wOF2 font fixture"],
	] as const;
	const app = new Hono().route("/", createUiAssetRoutes({ directory }));
	for (const [file, path, contentType, contents] of fixtures) {
		await writeFile(join(directory, file), contents);
		const response = await app.request(path);
		assert.equal(response.status, 200);
		assert.ok(response.headers.get("content-type")?.startsWith(contentType));
		assert.equal(await response.text(), contents);
		const head = await app.request(path, { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(head.headers.get("content-type"), response.headers.get("content-type"));
		assert.equal(await head.text(), "");
		for (const method of ["POST", "OPTIONS", "DELETE", "PATCH", "PUT"]) {
			const unsupported = await app.request(path, { method });
			assert.equal(unsupported.status, 405);
			assert.equal(unsupported.headers.get("allow"), "GET, HEAD");
		}
	}
});

test("prototype serves fresh source assets with isolated scope, MIME types and method handling", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "forge-prototype-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const prototypeDirectory = join(directory, "prototype");
	await mkdir(join(prototypeDirectory, "fonts"), { recursive: true });
	await mkdir(join(prototypeDirectory, "icons"));
	const app = new Hono().route("/", createUiAssetRoutes({ directory, prototypeDirectory }));
	for (const [file, contentType] of [
		["index.html", "text/html"],
		["app.js", "text/javascript"],
		["styles.css", "text/css"],
		["icons/folder.svg", "image/svg+xml"],
		["fonts/Mono.woff2", "font/woff2"],
		["favicon.ico", "image/x-icon"],
		["image.png", "image/png"],
	] as const) {
		await writeFile(join(prototypeDirectory, file), file);
		const path = `/prototype/${file}`;
		const response = await app.request(path);
		assert.equal(response.status, 200, path);
		assert.ok(response.headers.get("content-type")?.startsWith(contentType));
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(await response.text(), file);
		const head = await app.request(path, { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(await head.text(), "");
		const post = await app.request(path, { method: "POST" });
		assert.equal(post.status, 405);
		assert.equal(post.headers.get("allow"), "GET, HEAD");
	}
	assert.equal(await (await app.request("/prototype/")).text(), "index.html");
	const redirect = await app.request("/prototype");
	assert.equal(redirect.status, 308);
	assert.equal(redirect.headers.get("location"), "/prototype/");
	await writeFile(join(prototypeDirectory, "index.html"), "edited prototype");
	assert.equal(await (await app.request("/prototype/")).text(), "edited prototype");
	await writeFile(join(directory, "secret.js"), "secret");
	await writeFile(join(prototypeDirectory, "private.json"), "secret");
	await symlink(join(directory, "secret.js"), join(prototypeDirectory, "escaped.js"));
	await symlink(directory, join(prototypeDirectory, "outside"));
	for (const path of [
		"/prototype/missing.js",
		"/prototype/private.json",
		"/prototype/README.md",
		"/prototype/icons/",
		"/prototype/escaped.js",
		"/prototype/outside/secret.js",
		"/prototype/%2e%2e%2fsecret.js",
		"/prototype/%2fsecret.js",
		"/prototype/%5csecret.js",
		"/prototype/.hidden.js",
		"/prototype/file..js",
		"/prototype/%ZZ.js",
	]) {
		for (const method of ["GET", "HEAD", "POST"]) {
			const response = await app.request(path, { method });
			assert.equal(response.status, 404, `${method} ${path}`);
			assert.doesNotMatch(await response.text(), /secret|edited prototype/);
		}
	}
	for (const prototypeDirectory of [undefined, join(directory, "missing")]) {
		const unavailable = new Hono().route("/", createUiAssetRoutes({ directory, prototypeDirectory }));
		assert.equal((await unavailable.request("/prototype/")).status, 404);
		assert.equal((await unavailable.request("/prototype")).status, 404);
	}
});

test("asset scope rejects missing files, directories, encoded paths and symlink escape without HTML fallback", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "forge-ui-containment-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const ui = join(directory, "ui");
	await mkdir(join(ui, "assets"), { recursive: true });
	await writeFile(join(ui, "index.html"), "application");
	await writeFile(join(directory, "secret.js"), "secret");
	await writeFile(join(ui, "private.json"), "private");
	await symlink(join(directory, "secret.js"), join(ui, "assets/escaped-A123.js"));
	await symlink(join(directory, "secret.js"), join(ui, "assets/escaped-A123.svg"));
	await symlink(join(directory, "secret.js"), join(ui, "assets/escaped-A123.woff2"));
	await mkdir(join(ui, "assets/directory-A123.js"));
	await mkdir(join(ui, "assets/directory-A123.svg"));
	await mkdir(join(ui, "assets/directory-A123.woff2"));
	const app = new Hono().route("/", createUiAssetRoutes({ directory: ui }));
	for (const path of [
		"/unknown",
		"/private.json",
		"/index.html",
		"/assets/",
		"/assets/missing-A123.js",
		"/assets/directory-A123.js",
		"/assets/escaped-A123.js",
		"/assets/escaped-A123.svg",
		"/assets/escaped-A123.woff2",
		"/assets/directory-A123.svg",
		"/assets/directory-A123.woff2",
		"/assets/missing-A123.svg",
		"/assets/missing-A123.woff2",
		"/assets/../private.json",
		"/assets/%2e%2e%2fsecret.js",
		"/assets/%2Fsecret.js",
		"/assets/%5csecret.js",
		"/assets/%ZZ.js",
		"/assets/%2e%2e%2fsecret.svg",
		"/assets/%2e%2e%2fsecret.woff2",
		"/assets/%2Fsecret.svg",
		"/assets/%5csecret.woff2",
		"/assets/nested/file.js",
		"/assets/nested/file.svg",
		"/assets/nested/file.woff2",
		"/assets/unsupported.png",
		"/assets/index.html",
	]) {
		for (const method of ["GET", "HEAD", "POST"]) {
			const response = await app.request(path, { method });
			assert.equal(response.status, 404, `${method} ${path}`);
			assert.equal(response.headers.get("allow"), null);
			assert.doesNotMatch(await response.text(), /application|secret|private/);
		}
	}
	assert.equal(
		(await new Hono().route("/", createUiAssetRoutes({ directory: join(directory, "missing") })).request("/")).status,
		404,
	);
});
