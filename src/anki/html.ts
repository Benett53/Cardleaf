import { findClozes } from "../core/cloze";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const AUDIO = /\.(mp3|ogg|oga|wav|m4a|flac|opus)$/i;
const MEDIA = /\.(png|jpe?g|gif|svg|webp|bmp|avif|mp3|ogg|oga|wav|m4a|flac|opus|mp4|webm)$/i;

export const decodeEntities = (s: string) =>
	s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
		if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
		const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
		return code <= 0x10ffff ? String.fromCodePoint(code) : all;
	});

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Converts an Anki field to Markdown. `rename` maps a media name to the name used in the vault. */
export function htmlToMarkdown(html: string, rename: (name: string) => string = n => n): string {
	const kept: string[] = [];
	const keep = (s: string) => `\u0000${kept.push(s) - 1}\u0000`;
	const tex = (s: string) => decodeEntities(s.replace(/<br\s*\/?>|<\/?div[^>]*>/gi, " ").replace(/<[a-z/][^>]*>/gi, "")).trim();
	const embed = (name: string) => keep(`![[${rename(safeDecode(decodeEntities(name)))}]]`);

	let s = html
		.replace(/\[latex\]([\s\S]*?)\[\/latex\]/gi, (_, m) => tex(m))
		.replace(/\\\[([\s\S]*?)\\\]|\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, (_, a, b) => keep(`$$${tex(a ?? b)}$$`))
		.replace(/\\\(([\s\S]*?)\\\)|\[\$\]([\s\S]*?)\[\/\$\]/g, (_, a, b) => keep(`$${tex(a ?? b)}$`))
		.replace(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi, (all, a, b, c) => {
			const src: string = a ?? b ?? c;
			return /^[a-z]+:/i.test(src) ? keep(all) : embed(src);
		})
		.replace(/\[sound:([^\]]+)\]/g, (_, name) => embed(name))
		.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, m) => keep(codeBlock(decodeEntities(m.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim())))
		.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, m) => keep(inlineCode(decodeEntities(m.replace(/<[^>]+>/g, "")))))
		.replace(/<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, "")
		.replace(/\$/g, "\\$")
		.replace(/\r?\n/g, " ")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<hr[^>]*>/gi, "\n\n---\n\n")
		.replace(/<li[^>]*>/gi, "\n- ")
		.replace(/<\/?(div|p|ul|ol|li|h[1-6])(\s[^>]*)?>/gi, "\n")
		.replace(/<(b|strong)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "**$3**")
		.replace(/<(i|em)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, "*$3*")
		.replace(/<\/?(span|font|b|strong|i|em)(\s[^>]*)?>/gi, "");
	// Backticks and tildes from the package must not form code blocks that other plugins would run.
	s = decodeEntities(s)
		.replace(/`/g, "\\`")
		.replace(/~~~/g, "\\~~~")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n[ \t]+(?!-)/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	for (let i = 0; i < 2; i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[Number(n)]);
	// Code blocks bring their own surrounding newlines.
	return s.trim();
}

/** A fence without a language, longer than any backtick run inside. */
function codeBlock(code: string): string {
	const fence = "`".repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map(run => run.length + 1)));
	return `\n${fence}\n${code}\n${fence}\n`;
}

/** Plain text if it could be read as an inline query (`= …`, `$= …`). */
function inlineCode(code: string): string {
	return /^\s*\$?=/.test(code) || code.includes("`") ? code.replace(/[`$]/g, "\\$&") : `\`${code}\``;
}

function safeDecode(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

/** Anki ends a cloze at the first `}}`, so LaTeX braces need a space between them. */
function spaceClozes(text: string): string {
	let out = "";
	let last = 0;
	for (const c of findClozes(text)) {
		const answer = c.answer.replace(/\}(?=\})/g, "} ").replace(/\}$/, "} ");
		out += text.slice(last, c.start) + `{{c${c.num}::${answer}${c.hint === undefined ? "" : "::" + c.hint}}}`;
		last = c.end;
	}
	return out + text.slice(last);
}

/**
 * Converts Markdown to an Anki field. `media` resolves an embedded link to the file name
 * inside the package, or returns null if the link is not a media file.
 */
export function markdownToHtml(markdown: string, media: (link: string) => string | null = l => l): string {
	const kept: string[] = [];
	const keep = (s: string) => `\u0000${kept.push(s) - 1}\u0000`;
	const embed = (all: string, link: string) => {
		const path = safeDecode(link.trim());
		if (!MEDIA.test(path)) return all;
		const name = media(path);
		if (name === null) return all;
		return keep(AUDIO.test(name) ? `[sound:${name}]` : `<img src="${escapeHtml(name).replace(/"/g, "&quot;")}">`);
	};

	const s = spaceClozes(markdown)
		.replace(/```[^\n]*\n([\s\S]*?)\n?```/g, (_, code) => keep(`<pre>${escapeHtml(code)}</pre>`))
		.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`))
		.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => keep(`\\[${escapeHtml(m.trim())}\\]`))
		.replace(/(?<![\\$])\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$/g, (_, m) => keep(`\\(${escapeHtml(m)}\\)`))
		.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, embed)
		.replace(/!\[[^\]]*\]\((?![a-z]+:)<?([^)>]+)>?\)/g, embed)
		.replace(/\\\$/g, "$")
		.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
		.replace(/(?<![*\\])\*(?![*\s])([^*\n]+?)(?<!\s)\*(?!\*)/g, "<i>$1</i>")
		.replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
		.replace(/\n/g, "<br>");
	return s.replace(/\u0000(\d+)\u0000/g, (_, n) => kept[Number(n)]);
}
