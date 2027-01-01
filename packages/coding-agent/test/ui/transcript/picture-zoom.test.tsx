/** @jsxImportSource @oh-my-pi/pi-tui */
import { afterEach, beforeAll, expect, test } from "bun:test";
import { type JSXNode, signal } from "@oh-my-pi/pi-tui";
import { TerminalImages } from "@oh-my-pi/pi-tui/driver/images/store";
import { driverImages } from "@oh-my-pi/pi-tui/term/backend";
import { createTestTerminal, type TestTerminal, type TestTerminalOptions } from "@oh-my-pi/pi-tui/testing/terminal";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import "../../../src/ui/styles/tools/read";
import "../../../src/ui/styles/tools/block";
import "../../../src/ui/styles/transcript/exec-run";
import { readPresenter } from "../../../src/ui/tools/read";
import { ExecRun, ExecRunBlock } from "../../../src/ui/transcript/exec-run";
import { figureWorkSettled } from "../../../src/ui/transcript/figures/svg";
import { AssistantMessageBlock } from "../../../src/ui/transcript/messages/assistant-message";
import {
	DEFAULT_INLINE_IMAGE_COLUMNS,
	DEFAULT_INLINE_IMAGE_ROWS,
	followInlineImageLimits,
	setInlineImageLimits,
} from "../../../src/ui/transcript/messages/image";
import { UserMessage } from "../../../src/ui/transcript/messages/user-message";
import { ToolBlock, ToolCall } from "../../../src/ui/transcript/tool-block";
import { assistantMessage } from "../../helpers/agent-session-setup";
import { createModeTerminal, type ModeTerminal } from "../../helpers/mode-terminal";
import { KITTY } from "./messages/harness";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const COLUMNS = 120;
const ROWS = 30;
/** Rows of the chat's window: the screen less the one-row dock. */
const WINDOW = ROWS - 1;

type Attached = { type: "image"; data: string; mimeType: string };
let picture: Attached;
let newer: Attached;
let term: TestTerminal | undefined;

async function sized(width: number, height: number): Promise<Attached> {
	const data = await new Bun.Image(Buffer.from(PIXEL, "base64")).resize(width, height).png().toBase64();
	return { type: "image", data, mimeType: "image/png" };
}

beforeAll(async () => {
	picture = await sized(1300, 800);
	newer = await sized(1200, 800);
});

afterEach(() => {
	term?.dispose();
	term = undefined;
});

const text = (name: string, count: number): JSXNode => (
	<rows lines={Array.from({ length: count }, (_, i) => `${name} ${i}`)} />
);

const capabilities = () => KITTY;
const kittyImages = (placeholders: boolean) =>
	driverImages(new TerminalImages({ capabilities, placeholders: () => placeholders }), capabilities);

function open(main: () => JSXNode, options: TestTerminalOptions = {}): TestTerminal {
	term = createTestTerminal(() => ({ main: main(), dock: <rows lines={["> draft"]} /> }), {
		columns: COLUMNS,
		rows: ROWS,
		theme: loadThemeSync("dark"),
		capabilities: KITTY,
		images: kittyImages(true),
		screen: () => "fullscreen",
		pictureZoom: () => true,
		...options,
	});
	return term;
}

interface Frame {
	readonly row: number;
	readonly col: number;
	readonly width: number;
	readonly height: number;
}

/** The pictures whose top border is on screen, left to right and top to bottom. */
function frames(shown: TestTerminal): Frame[] {
	const screen = shown.screen();
	return screen.flatMap((line, row) =>
		[...line.matchAll(/╭─+╮/g)].map(match => {
			const width = match[0].length;
			const bottom = screen.findIndex((below, at) => at > row && below.includes(`╰${"─".repeat(width - 2)}╯`));
			return { row, col: match.index, width, height: bottom - row + 1 };
		}),
	);
}

function click(shown: TestTerminal, row: number, col: number): void {
	shown.mouse({ action: "press", button: "left", row, col, mods: [] });
	shown.mouse({ action: "release", button: "left", row, col, mods: [] });
}

const SMALL = { width: 28, height: 10 };
const attached = (...images: Attached[]): JSXNode => <UserMessage model={{ richText: ["see"], images }} />;
const prompt = (images: number): JSXNode => attached(...Array.from({ length: images }, () => picture));

test("a click enlarges a picture at the top of the chat's window, and another puts the chat back as it was", () => {
	const shown = open(() => [text("above", 40), prompt(1), text("below", 40)]);
	shown.backend.scroll(-32);
	shown.render();
	const before = shown.rows();
	const [small] = frames(shown);
	expect(small).toMatchObject(SMALL);
	expect(small!.row).toBeGreaterThan(0);

	click(shown, small!.row + 4, small!.col + 4);
	expect(frames(shown)).toEqual([expect.objectContaining({ row: 0, height: WINDOW })]);

	click(shown, 20, 20);
	expect(shown.rows()).toEqual(before);
});

test("one picture shown twice stands side by side, and only the clicked one grows", () => {
	const shown = open(() => [prompt(2), prompt(1)]);
	const [first, second, other] = frames(shown);
	expect(second).toMatchObject({ ...SMALL, row: first!.row, col: first!.col + SMALL.width + 1 });
	expect(other).toMatchObject(SMALL);

	click(shown, second!.row + 1, second!.col + 1);
	expect(frames(shown).map(frame => frame.width === SMALL.width)).toEqual([true, false]);
	shown.backend.scroll("end");
	shown.render();
	expect(frames(shown).at(-1)).toMatchObject(SMALL);
});

test("any part of a picture still in sight takes the click, small or enlarged", () => {
	const shown = open(() => [text("above", 40), prompt(1), text("below", 60)]);
	shown.backend.scroll("start");
	shown.backend.scroll(40);
	shown.render();
	const [small] = frames(shown);
	shown.backend.scroll(small!.row + 7);
	shown.render();
	const before = shown.rows();
	expect(frames(shown)).toEqual([]);

	click(shown, 1, 4);
	expect(frames(shown)).toEqual([expect.objectContaining({ row: 0, height: WINDOW })]);
	shown.backend.scroll(-10);
	shown.render();
	click(shown, WINDOW - 1, 4);
	expect(shown.rows()).toEqual(before);
});

test("an enlarged picture of a running tool stays enlarged when the tool is unfolded or reports again", () => {
	const call = new ToolCall({ id: "s", name: "screenshot", args: {} });
	call.updateResult({ content: [picture] }, true);
	const shown = open(() => <ToolBlock call={call} />);
	const [small] = frames(shown);
	click(shown, small!.row + 1, small!.col + 1);
	call.setExpanded(true);
	call.updateResult({ content: [{ type: "text", text: "half" }, picture] }, true);
	shown.render();
	expect(frames(shown)[0]!.width).toBeGreaterThan(SMALL.width);
});

test("an enlarged picture holds its place while the chat grows, and the next click follows the chat again", () => {
	const lines = signal<readonly string[]>([]);
	const shown = open(() => [text("above", 40), prompt(1), <rows lines={lines} />]);
	const [small] = frames(shown);
	click(shown, small!.row + 1, small!.col + 1);
	lines.set(Array.from({ length: 40 }, (_, i) => `below ${i}`));
	shown.render();
	expect(frames(shown)).toEqual([expect.objectContaining({ row: 0, height: WINDOW })]);
	click(shown, 10, 10);
	expect(shown.screen()[WINDOW - 1]).toContain("below 39");
});

test.each<[string, (app: ModeTerminal) => void]>([
	["the reader jumps to the next prompt", app => app.press("alt+pagedown")],
	[
		"a newer picture turns it into a line of text",
		app => {
			app.frame.shell.host!.driver.images.setBudget(1);
			app.frame.shell.transcript.append(() => text("more", 40));
			app.frame.shell.transcript.append(() => attached(newer));
		},
	],
])("the chat follows new output again once %s", async (_way, leave) => {
	const app = createModeTerminal({ columns: COLUMNS, rows: ROWS, env: { TERM_PROGRAM: "ghostty" } });
	app.frame.screen.set("fullscreen");
	await app.start();
	try {
		const { transcript } = app.frame.shell;
		const wide = (screen: string[]): boolean => screen.some(row => /╭─{40,}╮/.test(row) && !row.includes("╎"));
		transcript.append(() => text("above", 40));
		transcript.append(() => prompt(1), { prompt: true });
		transcript.append(() => text("the end", 1), { prompt: true });
		const thumbnail = `╭${"─".repeat(SMALL.width - 2)}╮`;
		await app.waitFor(screen => screen.some(row => row.includes(thumbnail)));
		const row = app.screen().findLastIndex(line => line.includes(thumbnail)) + 2;
		app.feed(`\x1b[<0;3;${row}M\x1b[<0;3;${row}m`);
		await app.waitFor(wide);
		leave(app);
		await app.settle();
		transcript.append(() => text("below", 40));
		await app.waitFor(screen => screen.some(line => line.includes("below 39")));
	} finally {
		await app.frame.shell.stop();
		app.dispose();
	}
});

test("a picture past the number the terminal draws at once is a line of text", async () => {
	const images = new TerminalImages({ capabilities, placeholders: () => true, budget: 1 });
	const shown = open(() => attached(picture, newer), { images: driverImages(images, capabilities) });
	images.settle();
	shown.render();
	expect(frames(shown)).toHaveLength(1);
	expect(shown.screen().some(row => row.trim() === "#1")).toBe(true);
});

test("a picture that already fits is drawn at its own size and takes no click", async () => {
	const icon = await sized(16, 16);
	const shown = open(() => attached(icon));
	const [small] = frames(shown);
	expect(small).toMatchObject({ width: 4, height: 3 });
	click(shown, small!.row + 1, small!.col + 1);
	expect(frames(shown)).toEqual([small!]);
});

test.each([
	["inline", { screen: () => "inline" }],
	["on a terminal that cannot put an image in cells of text", { images: kittyImages(false) }],
] as const)("%s, a picture keeps its usual size", (_name, options) => {
	const shown = open(() => [prompt(1), text("below", 1)], options);
	const before = shown.rows();
	expect(frames(shown)).toEqual([]);
	const top = before.findIndex(row => row.includes("see"));
	expect(before.findIndex(row => row.includes("below 0")) - top).toBeGreaterThan(20);
	click(shown, top + 4, 4);
	expect(shown.rows()).toEqual(before);
});

test("turning the thumbnails or the mouse off shows pictures at their usual size", async () => {
	const app = createModeTerminal({ columns: COLUMNS, rows: 60, env: { TERM_PROGRAM: "ghostty" } });
	app.frame.screen.set("fullscreen");
	await app.start();
	try {
		app.frame.shell.transcript.append(() => prompt(1));
		const thumbnail = `╭${"─".repeat(SMALL.width - 2)}╮`;
		const small = (screen: string[]): boolean => screen.some(row => row.includes(thumbnail));
		await app.waitFor(small);
		for (const setting of [app.frame.fullscreenThumbnails, app.frame.fullscreenMouse]) {
			setting.set(false);
			await app.waitFor(screen => !small(screen));
			setting.set(true);
			await app.waitFor(small);
		}
	} finally {
		await app.frame.shell.stop();
		app.dispose();
	}
});

const answer = (): JSXNode => (
	<AssistantMessageBlock
		model={{
			message: assistantMessage(`<img src="data:image/png;base64,${picture.data}" alt="shot">`),
			finalized: true,
			renderEmbeds: true,
		}}
	/>
);

test("an image limit below the thumbnail size holds until a click", async () => {
	const unfollow = followInlineImageLimits(() => undefined);
	setInlineImageLimits({ columns: 10, rows: 0 });
	try {
		const shown = open(() => [prompt(1), answer()]);
		await figureWorkSettled();
		shown.render();
		const [attached, answered] = frames(shown);
		expect([attached!.width, answered!.width]).toEqual([12, 12]);
		click(shown, attached!.row + 1, attached!.col + 1);
		expect(frames(shown)[0]).toMatchObject({ row: 0, height: WINDOW });
	} finally {
		setInlineImageLimits({ columns: DEFAULT_INLINE_IMAGE_COLUMNS, rows: DEFAULT_INLINE_IMAGE_ROWS });
		unfollow();
	}
});

const SOURCES: readonly [string, () => JSXNode][] = [
	["attached", () => prompt(1)],
	[
		"opened with read",
		() => {
			const call = new ToolCall({ id: "r", name: "read", args: { path: "/tmp/a.png" }, presenter: readPresenter });
			call.updateResult({ content: [picture] }, false);
			return <ToolBlock call={call} />;
		},
	],
	[
		"opened with a grouped read",
		() => (
			<AssistantMessageBlock
				model={{
					message: assistantMessage("Reading"),
					finalized: true,
					toolResultMedia: new Map([["r", { images: [picture] }]]),
				}}
			/>
		),
	],
	[
		"from a tool",
		() => {
			const call = new ToolCall({ id: "s", name: "screenshot", args: {} });
			call.updateResult({ content: [picture] }, false);
			return <ToolBlock call={call} />;
		},
	],
	[
		"from a command",
		() => {
			const run = new ExecRun({ kind: "bash", source: "draw" });
			run.setComplete(0, false, { images: [picture] });
			return <ExecRunBlock run={run} />;
		},
	],
	["in an answer", answer],
	[
		"of a web page",
		() => (
			<AssistantMessageBlock
				model={{
					message: assistantMessage('<iframe src="https://example.com/"></iframe>'),
					finalized: true,
					renderEmbeds: true,
					embedHost: { cwd: () => "/", capturePage: async () => Buffer.from(picture.data, "base64") },
				}}
			/>
		),
	],
];

test.each(SOURCES)("a picture %s is small until it is clicked", async (_source, build) => {
	const shown = open(() => build());
	await figureWorkSettled();
	shown.render();
	const [small, ...rest] = frames(shown);
	expect(rest).toEqual([]);
	expect(small).toMatchObject(SMALL);
	click(shown, small!.row + 2, small!.col + 2);
	expect(frames(shown)).toEqual([expect.objectContaining({ height: WINDOW })]);
});
