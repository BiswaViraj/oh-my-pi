/**
 * `image`: a registered blob drawn inline through the terminal's image
 * protocol (kitty, iTerm2, SIXEL) at its natural size in cells, shrunk
 * (never grown) to the width it got, its `max` box and the rows its parent
 * fixes.
 *
 * Without a drawable picture (no image protocol, no blob, no pixel size, a
 * format the protocol cannot draw, past the image budget) it shows its `alt`
 * text in `muted`, cut to the width, in the rows the picture would take.
 */
import type { TspExtent, TspImageProps } from "@oh-my-pi/pi-wire";
import { KITTY_PLACEHOLDER_MAX_CELLS } from "../../driver/images/kitty";
import type { ImageRows } from "../../driver/images/store";
import type { UiNode } from "../../node";
import { type BlobEntry, getBlob } from "../../native/blobs";
import { padTo, truncate } from "../../text/width";
import { type Block, definePainter, EMPTY_BLOCK, type Hit, type PaintContext, ZOOM_ACT } from "../paint";
import { stack } from "./layout";

const kBase64 = Symbol("pi-tui.image.base64");

interface EncodedBlob extends BlobEntry {
	[kBase64]?: string;
}

/** The base64 text of a blob's bytes (encoded once per blob). */
function base64Of(entry: EncodedBlob): string {
	let data = entry[kBase64];
	if (data === undefined) {
		data = Buffer.from(entry.bytes.buffer, entry.bytes.byteOffset, entry.bytes.byteLength).toString("base64");
		entry[kBase64] = data;
	}
	return data;
}

/** Cells an extent stands for on an axis `full` cells long (`"20ch"`, `"4lines"`, or a share). */
function extentCells(extent: TspExtent | undefined, full: number | undefined): number | undefined {
	if (extent === undefined) return undefined;
	if (typeof extent === "number") return full === undefined ? undefined : Math.max(1, Math.floor(extent * full));
	const cells = Number.parseInt(extent, 10);
	return Number.isFinite(cells) && cells > 0 ? cells : undefined;
}

/** The fallback label of an image node, styled. */
export function imageLabel(node: UiNode, cx: PaintContext): string {
	const props = node.props() as TspImageProps;
	return cx.theme.fg("muted", props.alt ?? "[Image]");
}

/** A picture to draw: a registered blob, its pixel size and an optional cell cap. */
export interface Picture {
	readonly blob?: string;
	readonly w?: number;
	readonly h?: number;
	readonly max?: TspImageProps["max"];
	/** Terminal-specific bounds used when the wire node leaves them unset. */
	readonly term?: { readonly max?: TspImageProps["max"] };
}

/**
 * What the terminal draws for `picture` at the context's size: its rows, the
 * cells they span and whether they show the image, with `label` (styled) as
 * the text fallback. Undefined when there is nothing to ask the terminal for
 * (no image protocol, no registered blob, no pixel size). `cells` draws it
 * only as cells of text, for a caller that puts other text on its rows.
 * `grow` fits it to its bounds even when its natural size is smaller.
 */
export function pictureRows(
	picture: Picture,
	cx: PaintContext,
	options: { readonly label: string; readonly cells?: boolean; readonly grow?: boolean },
): ImageRows | undefined {
	const fallback = truncate(options.label, cx.width);
	const entry = picture.blob ? getBlob(picture.blob) : undefined;
	if (!cx.images || !entry || !picture.blob || !picture.w || !picture.h) return undefined;
	const cell = cx.images.cell();
	const max = picture.max ?? picture.term?.max;
	const maxColumns = Math.max(1, Math.min(cx.width, extentCells(max?.w, cx.width) ?? cx.width));
	const maxRows = Math.max(
		1,
		Math.min(cx.height ?? Number.POSITIVE_INFINITY, extentCells(max?.h, cx.height) ?? Number.POSITIVE_INFINITY),
	);
	// Natural size when it fits; else the caps (the store scales to fit both, either way).
	const fits = Math.ceil(picture.w / cell.w) <= maxColumns && Math.ceil(picture.h / cell.h) <= maxRows;
	return cx.images.rows(
		{
			key: picture.blob,
			blob: picture.blob,
			data: base64Of(entry),
			mime: entry.mime,
			widthPx: picture.w,
			heightPx: picture.h,
		},
		{
			...(fits && !options.grow ? {} : { maxColumns, ...(Number.isFinite(maxRows) ? { maxRows } : {}) }),
			fallback,
			...(options.cells ? { cells: true } : {}),
		},
	);
}

/**
 * The rows of `picture` at the context's size, with `label` (styled) as the
 * text shown when it cannot be drawn.
 */
export function paintPicture(picture: Picture, cx: PaintContext, label: string): Block {
	if (cx.height === 0) return EMPTY_BLOCK;
	return { rows: pictureRows(picture, cx, { label })?.rows ?? [truncate(label, cx.width)] };
}

/** How image `node` draws at this size, when the terminal can try its blob. */
export function imageRows(node: UiNode, cx: PaintContext, label: string): ImageRows | undefined {
	return pictureRows(node.props() as TspImageProps, cx, { label });
}

/** The rows of image `node` at the context's size (`label`: its fallback text, styled). */
export function paintImage(node: UiNode, cx: PaintContext, label = imageLabel(node, cx)): Block {
	if (cx.height === 0) return EMPTY_BLOCK;
	return { rows: imageRows(node, cx, label)?.rows ?? [truncate(label, cx.width)] };
}

/** Most cells a small picture of the chat takes, without its border. */
const SMALL_COLUMNS = 26;
const SMALL_ROWS = 8;

/** A picture of the chat, and the text shown where it cannot be drawn (styled). */
export interface ChatPicture {
	readonly picture: Picture;
	readonly label: string;
	/** What tells it from the others of its node (default: its place among them). */
	readonly item?: string;
}

/**
 * Pictures of `node` that came together, where a click enlarges them (`cx.zoom`; elsewhere undefined):
 * small, bordered and side by side while they fit, an enlarged one as large as the chat's window allows.
 */
export function paintPictures(node: UiNode, pictures: readonly ChatPicture[], cx: PaintContext): Block | undefined {
	const zoom = pictures.length > 0 && cx.zoom;
	if (!zoom || !cx.images) return undefined;
	const box = cx.theme.symbols.box;
	const cell = cx.images.cell();
	const lines: { rows: string[]; hits: Hit[] }[] = [];
	let used = Number.POSITIVE_INFINITY;
	for (const [index, { picture, label, item = String(index) }] of pictures.entries()) {
		const room = zoom(node, item);
		const columns = Math.min(room ? KITTY_PLACEHOLDER_MAX_CELLS : SMALL_COLUMNS, cx.width - 2);
		const height = room ? Math.min(KITTY_PLACEHOLDER_MAX_CELLS, room - 2) : SMALL_ROWS;
		const area: PaintContext = Object.create(cx, {
			width: { value: Math.max(1, columns) },
			height: { value: Math.max(1, height) },
		});
		// Its own size limits hold while it is small: a click asks for more.
		const source: Picture = room ? { blob: picture.blob, w: picture.w, h: picture.h } : picture;
		const drawn = pictureRows(source, area, { label, grow: room > 0, cells: true });
		if (!drawn || drawn.state === "fallback") {
			lines.push({ rows: [truncate(label, cx.width)], hits: [] });
			used = Number.POSITIVE_INFINITY;
			continue;
		}
		const width = drawn.columns + 2;
		if (used + 1 + width > cx.width) {
			lines.push({ rows: [], hits: [] });
			used = -1;
		}
		const side = cx.theme.fg("muted", box.vertical);
		const edge = box.horizontal.repeat(drawn.columns);
		const rows = [
			cx.theme.fg("muted", `${box.topLeft}${edge}${box.topRight}`),
			...drawn.rows.map(row => `${side}${padTo(row, drawn.columns)}${side}`),
			cx.theme.fg("muted", `${box.bottomLeft}${edge}${box.bottomRight}`),
		];
		const line = lines.at(-1)!;
		const col = used + 1;
		rows.forEach((row, r) => {
			line.rows[r] = padTo(line.rows[r] ?? "", col) + row;
		});
		const whole = drawn.columns * cell.w >= picture.w! && drawn.rows.length * cell.h >= picture.h!;
		if (room || !whole) line.hits.push({ row: 0, col, width, height: rows.length, node, item, act: ZOOM_ACT });
		used = col + width;
	}
	return stack(lines, 1);
}

definePainter("image", (node, cx) => paintImage(node, cx));
