import esbuild from "esbuild";

const watch = process.argv.includes("--watch");
const context = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	outfile: "main.js",
	format: "cjs",
	platform: "browser",
	target: "es2023",
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
	loader: { ".wasm": "binary" },
	minify: !watch,
	sourcemap: watch ? "inline" : false,
	legalComments: "none",
	logLevel: "info",
	banner: {
		js: "/* Cardleaf, MIT license. Bundles ts-fsrs, sql.js, fflate and fzstd, see THIRD_PARTY_LICENSES.md. */",
	},
});
if (watch) await context.watch();
else {
	await context.rebuild();
	await context.dispose();
}
