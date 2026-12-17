const fileExtension = /\.(?:pdf|epub|mobi|azw3?|djvu|md|markdown|txt|html?|docx?|odt|rtf)$/i;
/** "z-library.sk", "1lib.sk", "libgen.li": a download site's name, not part of the title. */
const site = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,6}$/i;
const siteGroup = /\s*[([]([^()[\]]*)[)\]]/g;
const trailingSite = /\s+[-–|]\s+([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,6})\s*$/i;

/** A bracket group made only of site names, like "(z-library.sk, 1lib.sk, z-lib.sk)". */
const onlySites = (inside: string) => {
  const parts = inside.split(/[,;]/).map(part => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every(part => site.test(part));
};

/**
 * A stored title as people read it: "Intro_to_Algorithms (z-lib.org).pdf" becomes "Intro to Algorithms".
 * Display only: the stored title, and the file, keep the original name.
 */
export function displayTitle(title: string): string {
  const shown = title.trim()
    .replace(fileExtension, '')
    .replace(siteGroup, (group, inside: string) => onlySites(inside) ? '' : group)
    .replace(trailingSite, '')
    .replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return shown || title.trim();
}
