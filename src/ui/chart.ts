/** Single-series bar chart in the theme's accent color, with a tooltip per bar. */
export function barChart(container: HTMLElement, title: string, values: number[], label: (index: number) => string): void {
	const max = Math.max(1, ...values);
	const box = container.createDiv({ cls: "cardleaf-chart" });
	box.createDiv({ cls: "cardleaf-label", text: title });
	const scale = box.createDiv({ cls: "cardleaf-muted", text: `max ${Math.max(0, ...values)}` });
	const plot = box.createDiv({ cls: "cardleaf-bars" });
	const axis = box.createDiv({ cls: "cardleaf-axis cardleaf-muted" });
	axis.createSpan({ text: label(0) });
	axis.createSpan({ text: label(values.length - 1) });
	values.forEach((value, i) => {
		const text = `${label(i)}: ${value}`;
		const hit = plot.createDiv({ cls: "cardleaf-bar", attr: { "aria-label": text } });
		hit.createDiv().style.height = value ? `${Math.max(2, (value / max) * 100)}%` : "0";
		hit.addEventListener("mouseenter", () => scale.setText(text));
		hit.addEventListener("mouseleave", () => scale.setText(`max ${Math.max(0, ...values)}`));
	});
}
