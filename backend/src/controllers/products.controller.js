/**
 * Admin → Products (G2): product setup, onboarding steps and documents.
 * Routes are product-scoped (scopeTo), so product managers reach only their products.
 */
import multer from 'multer';
import AppError from '../utils/AppError.js';
import catchAsync from '../utils/catchAsync.js';
import prisma from '../config/database.js';
import { QUEUES } from '../queues/index.js';
import { enqueue } from '../queues/enqueue.js';
import * as admin from '../services/products/productAdmin.service.js';
import * as docs from '../services/products/documents.service.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: docs.MAX_UPLOAD_BYTES, files: 1 } });

/** One file in field "file"; multer errors become clear 4xx messages. */
export function receiveFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return next(new AppError(`The file is larger than ${docs.MAX_UPLOAD_BYTES / 1024 / 1024} MB.`, 413));
    return next(new AppError(`Upload failed: ${err.message}`, 400));
  });
}

export const createProduct = catchAsync(async (req, res) => {
  const { product, program } = await admin.createProduct(req.user, req.body);
  res.status(201).json({ success: true, product, program });
});

export const getSetup = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await admin.productSetup(req.params.productId)) });
});

export const updateProduct = catchAsync(async (req, res) => {
  await admin.updateProduct(req.params.productId, req.body);
  res.json({ success: true, ...(await admin.productSetup(req.params.productId)) });
});

export const saveSettings = catchAsync(async (req, res) => {
  await admin.saveSettings(req.params.productId, req.body);
  res.json({ success: true, ...(await admin.productSetup(req.params.productId)) });
});

export const startStep = catchAsync(async (req, res) => {
  const { jobId } = await admin.startStep(req.user, req.params.productId, req.params.step, { force: Boolean(req.body?.force) });
  res.status(202).json({ success: true, jobId });
});

export const listDocuments = catchAsync(async (req, res) => {
  res.json({ success: true, documents: await docs.listDocuments(req.params.productId) });
});

/** Upload (or replace with ?replaceId=) a document; indexing is queued on the ingest queue. */
export const uploadDocument = catchAsync(async (req, res) => {
  if (!req.file) throw new AppError('Choose a file to upload.', 400);
  const product = await prisma.products.findUniqueOrThrow({ where: { id: req.params.productId } });
  const { document, unchanged } = await docs.saveDocument({
    product,
    file: req.file,
    title: typeof req.body?.title === 'string' ? req.body.title.slice(0, 200) : null,
    replaceId: req.body?.replaceId || null,
  });
  let jobId = null;
  if (!unchanged) jobId = await enqueue(QUEUES.INGEST, 'index-document', { sourceId: document.id }, { attempts: 2 });
  res.status(unchanged ? 200 : 201).json({ success: true, document, unchanged, jobId });
});

export const removeDocument = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await docs.removeDocument(req.params.sourceId)) });
});
