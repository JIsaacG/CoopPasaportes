import { CoopSettings, MemberDocKind, MemberDocUpload, MemberInput, MemberStatus } from '@coopasaportes/contracts';
import { z } from 'zod';
import { activateMember, changeMemberStatus, createMember, deleteMemberDocument, getMember, listMembers, memberProfile, updateMember, uploadMemberDocument } from '../handlers/members.js';
import { P } from '../core/repo.js';
import { notFound } from '../errors.js';
import { generateObligations, updateSettings } from '../handlers/admin.js';
import { command, parse, query, type Register } from './kit.js';

const Id = z.object({ id: z.string().min(1) });
const DocParams = z.object({ id: z.string().min(1), kind: MemberDocKind });
const Revision = z.object({ revision: z.number().int().optional() });
const MemberQuery = z.object({ q: z.string().optional(), status: MemberStatus.optional() });

export const memberRoutes: Register = (app, d) => {
  app.get('/api/members', async (req) => {
    const q = parse(MemberQuery, req.query);
    return query(d, req, 'members.read', (c) => listMembers(c, q));
  });
  app.post('/api/members', async (req) => command(d, req, { name: 'member.create', permission: 'members.write', payload: parse(MemberInput, req.body), handler: createMember }));
  app.get('/api/members/:id', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'members.read', (c) => getMember(c, id));
  });
  app.get('/api/members/:id/profile', async (req) => {
    const { id } = parse(Id, req.params);
    return query(d, req, 'members.read', (c) => memberProfile(c, id));
  });
  app.put('/api/members/:id', async (req) => {
    const { id } = parse(Id, req.params);
    const { revision, ...patch } = parse(MemberInput.partial().merge(Revision), req.body);
    return command(d, req, { name: 'member.update', permission: 'members.write', payload: { id, patch, revision }, handler: updateMember });
  });
  app.post('/api/members/:id/activate', async (req) => command(d, req, { name: 'member.activate', permission: 'members.activate', payload: parse(Id, req.params), handler: activateMember }));
  app.post('/api/members/:id/status', async (req) => {
    const { id } = parse(Id, req.params);
    const body = parse(z.object({ status: MemberStatus, reason: z.string().min(3, 'Indique el motivo') }), req.body);
    return command(d, req, { name: 'member.status', permission: 'members.activate', payload: { id, ...body }, handler: changeMemberStatus });
  });


  app.get('/api/members/:id/documents/:kind', async (req) => {
    const { id, kind } = parse(DocParams, req.params);
    const { data: meta } = await query(d, req, 'members.read', (c) => c.repo.member(id).documents?.[kind]);
    if (!meta) throw notFound(kind === 'PHOTO' ? 'Foto' : 'Documento');
    const dataUrl = await d.exec.readFile(meta.path ?? P.memberDoc(id, kind));
    if (!dataUrl) throw notFound('Archivo del documento');
    return { ok: true, data: { kind, data_url: dataUrl, ...meta } };
  });
  // Las imágenes llegan comprimidas desde la web; el límite cubre una foto grande codificada en base64.
  app.post('/api/members/:id/documents/:kind', { bodyLimit: 4_000_000 }, async (req) => {
    const params = parse(DocParams, req.params);
    const { data_url } = parse(MemberDocUpload, req.body);
    return command(d, req, { name: 'member.document.upload', permission: 'members.write', payload: { ...params, data_url }, handler: uploadMemberDocument });
  });
  app.delete('/api/members/:id/documents/:kind', async (req) =>
    command(d, req, { name: 'member.document.delete', permission: 'members.write', payload: parse(DocParams, req.params), handler: deleteMemberDocument }));

  app.post('/api/contributions/generate', async (req) =>
    command(d, req, { name: 'contributions.generate', permission: 'contributions.write', payload: parse(z.object({ period: z.string() }), req.body), handler: generateObligations }));

  app.get('/api/settings', async (req) => query(d, req, null, (c) => c.repo.settings()));
  app.put('/api/settings', async (req) =>
    command(d, req, { name: 'settings.update', permission: 'settings.write', payload: parse(CoopSettings.partial(), req.body), handler: updateSettings }));
};
