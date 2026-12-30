import type { DocumentCovers } from './document-covers.js';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { DocumentAnnotation, DocumentFormat, DocumentRevision, LibraryCourse, LibraryDocument, LibraryMark, LibraryView, LibraryWorkspace, OrganizeProposal } from '../shared/library.js';
import { isPdf } from './pdf-pages.js';
import type { ScanService } from './scan-service.js';

export const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f-]{27,36}$/i;
type Maybe<T> = Promise<T> | T;

export interface LibraryApi {
  view(timeZone?: string): Maybe<LibraryView>;
  createCourse(body: unknown): Maybe<LibraryCourse>;
  patchCourse(id: string, body: unknown): Maybe<LibraryCourse>;
  deleteCourse(id: string, keepItems: boolean): Maybe<unknown>;
  createWorkspace(body: unknown): Maybe<LibraryWorkspace>;
  patchWorkspace(id: string, body: unknown): Maybe<LibraryWorkspace>;
  deleteWorkspace(id: string): Maybe<unknown>;
  upload(courseId: string, query: unknown, data: Buffer, contentType: string): Maybe<LibraryDocument>;
  uploadUnsorted(query: unknown, data: Buffer, contentType: string): Maybe<LibraryDocument>;
  uploadToWorkspace(workspaceId: string, query: unknown, data: Buffer, contentType: string): Maybe<LibraryDocument>;
  addLink(body: unknown): Maybe<LibraryDocument>;
  placeDocument(id: string, body: unknown): Maybe<LibraryDocument>;
  acceptProposal(id: string, timeZone?: string): Maybe<LibraryView>;
  changeProposal(id: string, body: unknown, timeZone?: string): Maybe<LibraryView>;
  dismissProposal(id: string): Maybe<OrganizeProposal>;
  undoProposal(id: string, timeZone?: string): Maybe<LibraryView>;
  document(id: string): Maybe<LibraryDocument & { marks: LibraryMark[] }>;
  renameDocument(id: string, body: unknown): Maybe<LibraryDocument>;
  file(documentId: string): Maybe<{ data: Buffer; mimeType: string; filename: string }>;
  revisions(documentId: string): Maybe<DocumentRevision[]>;
  revisionFile(documentId: string, revision: unknown): Maybe<{ data: Buffer; mimeType: string; filename: string }>;
  annotations(documentId: string): Maybe<DocumentAnnotation[]>;
  saveRevision(documentId: string, query: unknown, data: Buffer): Maybe<{ revision: DocumentRevision; annotations: DocumentAnnotation[] }>;
  setPosition(documentId: string, body: unknown): Maybe<unknown>;
  deleteDocument(id: string, keepItems: boolean): Maybe<unknown>;
  retryDocument(id: string): Maybe<LibraryDocument>;
  createMark(documentId: string, body: unknown): Maybe<LibraryMark>;
  undoMark(id: string): Maybe<unknown>;
  skipMark(id: string): Maybe<LibraryMark>;
  retryMark(id: string): Maybe<LibraryMark>;
}

export class RouteError extends Error { constructor(public status: number, message: string) { super(message); } }
export const statusOf = (error: unknown) => {
  const status = (error as { status?: unknown })?.status;
  return error instanceof Error && typeof status === 'number' && status >= 400 && status < 600 ? status : null;
};
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
export const zoneQuery = z.object({ timeZone: z.string().min(1).max(100).refine(validZone, 'Unknown time zone.') }).strict();

const formats: Record<string, DocumentFormat> = { 'application/pdf': 'pdf', 'application/epub+zip': 'epub', 'text/markdown': 'md', 'text/plain': 'txt' };
const mimeOf = (req: { headers: { 'content-type'?: string } }) => (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
const epubMimetype = Buffer.from('mimetypeapplication/epub+zip');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const matchesFormat = (data: Buffer, format: DocumentFormat) => {
  if (format === 'pdf') return isPdf(data);
  if (format === 'epub') return data.length > 58 && data.readUInt32LE(0) === 0x04034b50 && data.subarray(30, 30 + epubMimetype.length).equals(epubMimetype);
  if (data.includes(0)) return false;
  try { utf8.decode(data); return true; } catch { return false; }
};
const keepItems = z.object({ keepItems: z.enum(['true', 'false']).default('true') }).strict();
const empty = z.object({}).strict();
const keep = (req: Request) => keepItems.parse(req.query).keepItems === 'true';
const noBody = (req: Request) => empty.parse(req.body ?? {});
const ok = (res: Response) => res.json({ ok: true });
const rawUpload = express.raw({ limit: MAX_UPLOAD_BYTES, type: req => mimeOf(req) in formats });
const rawPdf = express.raw({ limit: MAX_UPLOAD_BYTES, type: req => mimeOf(req) === 'application/pdf' });
const sendFile = (res: Response, file: { data: Buffer; mimeType: string; filename: string }) => {
  res.attachment(file.filename);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(file.mimeType.startsWith('text/') ? `${file.mimeType}; charset=utf-8` : file.mimeType).send(file.data);
};
const uploaded = (req: Request) => {
  const format = formats[mimeOf(req)];
  if (!format || !Buffer.isBuffer(req.body)) throw new RouteError(415, 'Upload a PDF, EPUB, Markdown or plain text file.');
  if (!req.body.length || !matchesFormat(req.body, format)) throw new RouteError(415, 'The file does not match its declared type.');
  return req.body;
};
const zoneOf = (req: Request) => zoneQuery.partial().parse(req.query).timeZone;

export function libraryRoutes(service: LibraryApi, covers?: DocumentCovers, scans?: ScanService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid library ID.')));
  router.get('/', async (req, res) => res.json(await service.view(zoneOf(req))));
  router.post('/courses', async (req, res) => res.status(201).json(await service.createCourse(req.body)));
  router.patch('/courses/:id', async (req, res) => res.json(await service.patchCourse(req.params.id, req.body)));
  router.delete('/courses/:id', async (req, res) => { await service.deleteCourse(req.params.id, keep(req)); ok(res); });
  router.post('/courses/:id/documents', rawUpload, async (req, res) => res.status(202).json(await service.upload(req.params.id, req.query, uploaded(req), mimeOf(req))));
  router.post('/workspaces', async (req, res) => res.status(201).json(await service.createWorkspace(req.body)));
  router.patch('/workspaces/:id', async (req, res) => res.json(await service.patchWorkspace(req.params.id, req.body)));
  router.delete('/workspaces/:id', async (req, res) => { noBody(req); await service.deleteWorkspace(req.params.id); ok(res); });
  router.post('/workspaces/:id/documents', rawUpload, async (req, res) => res.status(202).json(await service.uploadToWorkspace(req.params.id, req.query, uploaded(req), mimeOf(req))));
  router.post('/documents', rawUpload, async (req, res) => res.status(202).json(await service.uploadUnsorted(req.query, uploaded(req), mimeOf(req))));
  router.post('/links', async (req, res) => res.status(202).json(await service.addLink(req.body)));
  router.patch('/documents/:id/place', async (req, res) => res.json(await service.placeDocument(req.params.id, req.body ?? {})));
  router.post('/proposals/:id/accept', async (req, res) => { noBody(req); res.json(await service.acceptProposal(req.params.id, zoneOf(req))); });
  router.post('/proposals/:id/change', async (req, res) => res.json(await service.changeProposal(req.params.id, req.body, zoneOf(req))));
  router.post('/proposals/:id/dismiss', async (req, res) => { noBody(req); res.json(await service.dismissProposal(req.params.id)); });
  router.post('/proposals/:id/undo', async (req, res) => { noBody(req); res.json(await service.undoProposal(req.params.id, zoneOf(req))); });
  router.get('/documents/:id', async (req, res) => res.json(await service.document(req.params.id)));
  router.patch('/documents/:id', async (req, res) => res.json(await service.renameDocument(req.params.id, req.body)));
  router.get('/documents/:id/file', async (req, res) => sendFile(res, await service.file(req.params.id)));
  router.get('/documents/:id/cover', async (req, res) => {
    const document = await service.document(req.params.id);
    const image = covers && await covers.cover(document.fileSha256, document.format, async () => (await service.revisionFile(req.params.id, 0)).data);
    if (!image) throw new RouteError(404, 'This resource has no cover.');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('image/jpeg').send(image);
  });
  router.put('/documents/:id/file', rawPdf, async (req, res) => {
    if (mimeOf(req) !== 'application/pdf' || !Buffer.isBuffer(req.body)) throw new RouteError(415, 'Save a PDF.');
    res.json(await service.saveRevision(req.params.id, req.query, req.body));
  });
  router.get('/documents/:id/revisions', async (req, res) => res.json(await service.revisions(req.params.id)));
  router.get('/documents/:id/revisions/:revision/file', async (req, res) => sendFile(res, await service.revisionFile(req.params.id, req.params.revision)));
  router.get('/documents/:id/annotations', async (req, res) => res.json(await service.annotations(req.params.id)));
  router.get('/documents/:id/scan', async (req, res) => {
    const { offset } = z.object({ offset: z.coerce.number().int().min(0).default(0) }).strict().parse(req.query);
    await service.document(req.params.id);
    res.json(scans?.pages(req.params.id, offset) ?? []);
  });
  router.post('/documents/:id/scan/retry', async (req, res) => { noBody(req); await service.document(req.params.id); scans?.retry(req.params.id); ok(res); });
  router.put('/documents/:id/position', async (req, res) => { await service.setPosition(req.params.id, req.body); ok(res); });
  router.delete('/documents/:id', async (req, res) => { await service.deleteDocument(req.params.id, keep(req)); ok(res); });
  router.post('/documents/:id/retry', async (req, res) => { noBody(req); res.status(202).json(await service.retryDocument(req.params.id)); });
  router.post('/documents/:id/marks', async (req, res) => res.status(202).json(await service.createMark(req.params.id, req.body)));
  router.delete('/marks/:id', async (req, res) => { await service.undoMark(req.params.id); ok(res); });
  router.post('/marks/:id/skip', async (req, res) => { noBody(req); res.json(await service.skipMark(req.params.id)); });
  router.post('/marks/:id/retry', async (req, res) => { noBody(req); res.status(202).json(await service.retryMark(req.params.id)); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if ((error as { type?: string })?.type === 'entity.too.large') return res.status(413).json({ error: 'Uploads are limited to 150 MB.' });
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid library request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
