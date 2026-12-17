/** A phone paired over the home network. Its secret never leaves the server except once, as the phone's cookie. */
export interface PairedPhone { id: string; name: string; pairedAt: string; lastSeenAt: string | null }

/** A one-time pairing link, shown on the desktop as a QR code. The token is in the fragment, so it never reaches a log. */
export interface PairingOffer { url: string; expiresAt: string }

export type NotesFolderState = 'off' | 'watching' | 'missing' | 'error';
export interface NotesFolderStatus { path: string | null; state: NotesFolderState; lastPageAt: string | null }

export interface DevicesStatus {
  phones: PairedPhone[];
  pairing: PairingOffer | null;
  /** The home-network address phones reach while a pairing exists; null when no network is found. */
  address: string | null;
  notesFolder: NotesFolderStatus;
}

/** Where the desktop is waiting for an answer. set and number identify the question as the learner sees it ("2 / 5"),
 * so a notes page with "2" written on it can find it. */
export interface WaitingAnswer { key: string; set?: string; number?: number }

/** Photos, video frames or a notes page that arrived for a waiting answer. */
export interface Delivery { id: string; source: 'phone' | 'folder'; images: string[]; transcript?: string; createdAt: string }

export const PHONE_MAX_PHOTOS = 4;
export const PHONE_VIDEO_FRAMES = 3;

/** API contract (desktop, loopback only)
 * GET    /api/devices                                → DevicesStatus
 * POST   /api/devices/pairing                        → PairingOffer   (opens the home-network listener)
 * DELETE /api/devices/pairing                        → DevicesStatus
 * DELETE /api/devices/phones/:id                     → DevicesStatus  (revoke; the listener closes when nothing is paired)
 * PUT    /api/devices/notes-folder {path: string|null} → NotesFolderStatus
 * GET    /api/devices/inbox?key=&set=&number=        → {deliveries: Delivery[]}  (also marks the answer as waiting; poll while it is open)
 * DELETE /api/devices/inbox?key=                     → 204            (no longer waiting)
 *
 * Phone (home network only, a separate listener; nothing else is served there)
 * GET  /                     → the phone page
 * POST /api/pair {token, name} → {paired: true} and the phone's cookie
 * GET  /api/state            → {paired: boolean, waiting: boolean}
 * POST /api/photos {images}  → {delivered: true}
 * POST /api/video  (video/* body) → {delivered: true}  (becomes a few frames plus a local transcript)
 */
