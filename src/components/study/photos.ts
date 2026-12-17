export function photoSource(id: string) {
  return id.startsWith('data:image/') ? id : '/api/snapshots/' + encodeURIComponent(id);
}
export function photoIds(record: { snapshotId?: string; snapshotIds?: string[] }) {
  return record.snapshotIds?.length ? record.snapshotIds : record.snapshotId ? [record.snapshotId] : [];
}
export function workPhotoLabel(count: number) {
  return count === 1 ? 'Photo of my work' : 'Photos of my work';
}
/** A photo to show enlarged and the button that opened it (focus returns there). */
export type PhotoOpen = { id: string; opener: HTMLButtonElement };
