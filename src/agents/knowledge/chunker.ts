/**
 * Week 8 — split knowledge documents into chunks for embedding.
 *
 * The handbook chunks raw text every 600 characters with 100 characters of
 * overlap. That can cut a definition or a table row in half, so here we:
 *   1. split the Markdown into sections at its headings,
 *   2. pack each section's lines into ~600-character chunks with ~100
 *      characters of overlap (whole lines, so table rows stay intact),
 *   3. repeat a table's header row at the top of every chunk that starts
 *      inside the table, so each chunk still says what its columns are.
 * Each chunk also remembers its full section, so retrieval can hand the
 * model the whole section (e.g. every column of a table), not a fragment.
 */

export const CHUNK_SIZE = 600;
export const CHUNK_OVERLAP = 100;
export const MAX_SECTION_CHARS = 4000; // longer sections fall back to just the chunk

export interface KnowledgeDoc {
  id: string; // stable id, e.g. "knowledge/glossary.md"
  title: string;
  source: string; // where the content came from, shown to the user
  content: string; // Markdown, without frontmatter
}

export interface Section {
  heading: string; // "California Sold › Columns" (heading path, without the doc title)
  text: string; // the section's body
}

export interface Chunk {
  docId: string;
  index: number; // position within the document
  heading: string;
  text: string; // what gets embedded
  sectionText: string; // what retrieval returns
}

/** The handbook's character chunker, used for any single line longer than a chunk. */
export function chunkText(
  text: string,
  size = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP,
): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < text.length; start += size - overlap) {
    chunks.push(text.slice(start, start + size));
    if (start + size >= text.length) break;
  }
  return chunks;
}

/** Split Markdown at headings. Each section knows the path of headings above it. */
export function splitSections(markdown: string): Section[] {
  const sections: Section[] = [];
  const path: string[] = []; // path[0] = "#" heading, path[1] = "##", …
  let body: string[] = [];

  const flush = () => {
    const text = body.join("\n").trim();
    // Skip the "#" title from the path: every chunk already carries the doc title.
    if (text) sections.push({ heading: path.slice(1).filter(Boolean).join(" › "), text });
    body = [];
  };

  for (const line of markdown.split("\n")) {
    const h = line.match(/^(#{1,6})\s+(.*\S)\s*$/);
    if (h) {
      flush();
      const level = h[1]!.length;
      path.length = level; // drop deeper headings from the previous section
      path[level - 1] = h[2]!;
      continue;
    }
    body.push(line);
  }
  flush();
  return sections;
}

const isTableRow = (line: string) => line.trimStart().startsWith("|");
const isTableDivider = (line: string) => /^\s*\|[\s|:-]+\|\s*$/.test(line);

/** Pack a section's lines into chunks of about `size` characters with `overlap` carried over. */
export function packLines(
  text: string,
  size = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP,
): string[] {
  // Long single lines are pre-split so no piece is bigger than a chunk.
  const lines = text.split("\n").flatMap((l) => (l.length > size ? chunkText(l, size, overlap) : [l]));
  const chunks: string[] = [];
  let current: string[] = [];
  let length = 0;
  let tableHeader: string[] = []; // header + divider of the table we're in

  const emit = () => {
    if (current.some((l) => l.trim())) chunks.push(current.join("\n").trim());
    // Start the next chunk with the last few lines (up to `overlap` characters).
    const carry: string[] = [];
    let carried = 0;
    for (let i = current.length - 1; i >= 0; i--) {
      const l = current[i]!;
      if (carried + l.length > overlap || tableHeader.includes(l)) break;
      carry.unshift(l);
      carried += l.length + 1;
    }
    current = carry;
    length = carried;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Track the current table's header so later chunks can repeat it.
    if (isTableRow(line) && i + 1 < lines.length && isTableDivider(lines[i + 1]!)) {
      tableHeader = [line, lines[i + 1]!];
    } else if (!isTableRow(line)) {
      tableHeader = [];
    }

    if (length + line.length + 1 > size && current.length > 0) {
      emit();
      if (isTableRow(line) && tableHeader.length && !tableHeader.includes(line)) {
        current = [...tableHeader, ...current.filter((l) => isTableRow(l) && !tableHeader.includes(l))];
        length = current.reduce((n, l) => n + l.length + 1, 0);
      }
    }
    current.push(line);
    length += line.length + 1;
  }
  emit();
  return chunks;
}

/** A document → its chunks, each labeled with the doc title and heading path. */
export function chunkDocument(doc: KnowledgeDoc): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(doc.content)) {
    const label = section.heading ? `${doc.title} › ${section.heading}` : doc.title;
    const sectionText =
      section.text.length <= MAX_SECTION_CHARS ? section.text : null;
    for (const piece of packLines(section.text)) {
      chunks.push({
        docId: doc.id,
        index: chunks.length,
        heading: label,
        text: piece,
        sectionText: sectionText ?? piece,
      });
    }
  }
  return chunks;
}
