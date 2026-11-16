import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../db/database.ts';
import { createDefaultRouter, createRequestHandler } from '../http/server.ts';
import { createSkillLibraryTools } from '../pi/tools/skillLibraryTools.ts';

test('authenticated remote import changes skill_use from rejected to readable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-install-access-'));
  const db = await openDatabase({ stateDir: join(root, 'state') });
  try {
    const path = join(root, '.codex', 'skills', 'install-fixture');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'SKILL.md'), '---\nname: install-fixture\ndescription: fixture\n---\nInstallation verified.');
    const handle = createRequestHandler(createDefaultRouter({ database: db, localSkillHomeDir: root }), 'fixture-token');
    const request = (method: string, authenticated: boolean) => new Request('http://remote.test/api/pi/skill-library/local-import', {
      method, headers: { 'content-type': 'application/json', ...(authenticated ? { authorization: 'Bearer fixture-token' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify({ agent: 'codex', name: 'install-fixture' }) } : {}),
    });
    for (const method of ['GET', 'POST']) expect((await handle(request(method, false))).status).toBe(401);
    const use = () => createSkillLibraryTools(db, undefined, { source: 'runner_chat' }).find(tool => tool.name === 'skill_use')!
      .execute('fixture', { id: 'install-fixture' }, undefined, undefined, undefined as never);
    await expect(use()).rejects.toThrow('技能未启用');
    const scan = await handle(request('GET', true));
    expect(scan.status).toBe(200);
    expect(await scan.json()).toMatchObject({ server_local: false });
    expect((await handle(request('POST', true))).status).toBe(200);
    expect(JSON.stringify(await use())).toContain('Installation verified');
    const skills = await handle(new Request('http://remote.test/api/pi/skills', { headers: { authorization: 'Bearer fixture-token' } }));
    const body = await skills.json() as { skills: Array<{ id: string }> };
    expect(body.skills.find(skill => skill.id === 'install-fixture')).toMatchObject({ enabled: true, availability_status: 'ready' });
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});
