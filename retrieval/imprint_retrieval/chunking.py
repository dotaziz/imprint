"""Open Notebook's chunking (open_notebook/utils/chunking.py) with lengths counted in the embedder's own tokens."""

from collections.abc import Callable
from dataclasses import dataclass

from langchain_text_splitters import RecursiveCharacterTextSplitter

CHUNK_TOKENS = 400
OVERLAP_TOKENS = int(CHUNK_TOKENS * 0.15)
MIN_CHUNK_TOKENS = 5
SEPARATORS = ["\n\n", "\n", ". ", ", ", " ", ""]
VERSION = 1


@dataclass
class PageSpan:
    ordinal: int
    from_page: int
    to_page: int
    text: str


def chunk_text(text: str, count: Callable[[str], int], size: int = CHUNK_TOKENS, overlap: int = OVERLAP_TOKENS) -> list[str]:
    """Short text stays whole; once split, pieces under the minimum go, unless that would leave none."""
    if not text.strip():
        return []
    if count(text) <= size:
        return [text.strip()]
    splitter = RecursiveCharacterTextSplitter(chunk_size=size, chunk_overlap=overlap, length_function=count, separators=SEPARATORS)
    chunks = [chunk.strip() for chunk in splitter.split_text(text) if chunk.strip()]
    if len(chunks) < 2:
        return chunks
    kept = [chunk for chunk in chunks if count(chunk) >= MIN_CHUNK_TOKENS]
    return kept or chunks


def overlap_length(previous: str, chunk: str, count: Callable[[str], int], overlap: int) -> int:
    """The longest tail of previous that chunk begins with and that fits in the splitter's overlap: where chunk starts
    inside its predecessor. Text repeated beyond the overlap is a new occurrence, not the overlap."""
    if overlap <= 0:
        return 0
    probe = chunk[: min(len(chunk), 32)]
    at = previous.find(probe)
    while at >= 0:
        tail = previous[at:]
        if chunk.startswith(tail) and count(tail) <= overlap:
            return len(tail)
        at = previous.find(probe, at + 1)
    return next((k for k in range(min(len(previous), len(chunk), len(probe) - 1), 0, -1) if previous.endswith(chunk[:k]) and count(chunk[:k]) <= overlap), 0)


def chunk_pages(pages: list[tuple[int, str]], count: Callable[[str], int], section_starts: set[int] = frozenset(), size: int = CHUNK_TOKENS, overlap: int = OVERLAP_TOKENS) -> list[PageSpan]:
    """Pages join with a blank line, so a page break is a paragraph break; no chunk crosses a section start."""
    sections: list[list[tuple[int, str]]] = [[]]
    for page, text in pages:
        if page in section_starts and sections[-1]:
            sections.append([])
        if text.strip():
            sections[-1].append((page, text))
    spans: list[PageSpan] = []
    for section in sections:
        if not section:
            continue
        offsets: list[tuple[int, int]] = []
        text = ""
        for page, page_text in section:
            if text:
                text += "\n\n"
            offsets.append((len(text), page))
            text += page_text

        def page_at(index: int) -> int:
            found = offsets[0][1]
            for at, page in offsets:
                if at > index:
                    break
                found = page
            return found

        previous_start, previous_end, previous = 0, 0, ""
        for chunk in chunk_text(text, count, size, overlap):
            # A chunk can only begin inside its predecessor's overlapping tail, so search from there:
            # an earlier copy of the same words elsewhere in the text is never taken for it.
            shared = overlap_length(previous, chunk, count, overlap)
            at = text.find(chunk, max(previous_start + 1 if previous else 0, previous_end - shared))
            start = at if at >= 0 else previous_end
            spans.append(PageSpan(len(spans), page_at(start), page_at(start + max(len(chunk) - 1, 0)), chunk))
            previous_start, previous_end, previous = start, start + len(chunk), chunk
    return spans
