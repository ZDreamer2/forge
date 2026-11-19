import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { type Handler, Hono } from "hono";

type Deps = { directory: string; prototypeDirectory?: string };

export function createUiAssetRoutes({ directory, prototypeDirectory }: Deps) {
	const routes = new Hono();
	const serve: Handler = async (context) => {
		const path = context.req.path;
		const prototype = path === "/prototype" || path.startsWith("/prototype/");
		const assetDirectory = prototype ? prototypeDirectory : directory;
		if (!assetDirectory) return context.notFound();
		const assetPath = prototype
			? path.slice("/prototype".length).replace(/^\//, "") || "index.html"
			: path === "/"
				? "index.html"
				: path.slice(1);
		if (prototype) {
			if (
				!/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/)*[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:html|js|css|svg|woff2|ico|png)$/.test(
					assetPath,
				)
			)
				return context.notFound();
		} else if (path !== "/" && !/^\/assets\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:js|css|svg|woff2)$/.test(path)) {
			return context.notFound();
		}
		if (assetPath.includes("..")) return context.notFound();
		let file: string;
		try {
			const root = await realpath(assetDirectory);
			file = await realpath(resolve(root, assetPath));
			const contained = relative(root, file);
			if (contained.startsWith("..") || isAbsolute(contained) || !(await stat(file)).isFile())
				return context.notFound();
		} catch (error) {
			if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR"].includes(String(error.code))) {
				return context.notFound();
			}
			throw error;
		}
		if (!["GET", "HEAD"].includes(context.req.method)) {
			context.header("Allow", "GET, HEAD");
			return context.json({ error: { code: "method_not_allowed", message: "Method not allowed" } }, 405);
		}
		if (prototype) {
			context.header("Cache-Control", "no-store");
			if (path === "/prototype") return context.redirect("/prototype/", 308);
		}
		context.header(
			"Content-Type",
			assetPath.endsWith(".html")
				? "text/html; charset=utf-8"
				: path.endsWith(".js")
					? "text/javascript; charset=utf-8"
					: path.endsWith(".css")
						? "text/css; charset=utf-8"
						: path.endsWith(".svg")
							? "image/svg+xml"
							: path.endsWith(".ico")
								? "image/x-icon"
								: path.endsWith(".png")
									? "image/png"
									: "font/woff2",
		);
		if (context.req.method === "HEAD") return context.body(null);
		return context.body(new Uint8Array(await readFile(file)));
	};
	routes.all("/", serve);
	routes.all("/assets/*", serve);
	routes.all("/prototype", serve);
	routes.all("/prototype/*", serve);
	return routes;
}
