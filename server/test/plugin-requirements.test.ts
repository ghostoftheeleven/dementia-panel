import { expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { PluginService } from '../src/services/plugin.service.js';

it('сверяет закреплённые требования с целевой версией и не скрывает повреждённый манифест', () => {
  initDatabase();
  const add = db.prepare("INSERT INTO installed_plugins(id,repo_id,version,manifest_json) VALUES (?, 'local', '1.0.0', ?)");
  add.run('a', JSON.stringify({ id: 'a', version: '1.0.0', min_panel_version: '0.3.10', sdk_version: 5 }));
  add.run('b', '{');
  add.run('c', JSON.stringify({ id: 'c', version: '1.0.0', sdk_version: 6 }));
  expect(PluginService.checkRequirements('v0.3.9')).toMatchObject([
    { id: 'a', meets_minimum: false, sdk: 5 }, { id: 'b', meets_minimum: null },
    { id: 'c', sdk: 6, current_sdk: 5 },
  ]);
  expect(PluginService.checkRequirements('0.3.10')[0].meets_minimum).toBe(true);
  expect(() => PluginService.checkRequirements('bad')).toThrow();
});
