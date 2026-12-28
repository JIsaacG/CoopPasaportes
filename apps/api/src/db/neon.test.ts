import { describe, expect, it } from 'vitest';
import { appPooledUrl, neonClientConfig } from './neon.js';

describe('conexión a Neon', () => {
  it('fuerza verify-full y arma la URL del pooler con el login de la API', () => {
    const owner = 'postgresql://neondb_owner:secreta@ep-x-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require';
    expect(new URL(neonClientConfig(owner).connectionString!).searchParams.get('sslmode')).toBe('verify-full');
    const app = new URL(appPooledUrl(owner, 'nueva'));
    expect([app.username, app.password, app.hostname]).toEqual(['coopasaportes_api', 'nueva', 'ep-x-pooler.us-east-1.aws.neon.tech']);
  });
});
