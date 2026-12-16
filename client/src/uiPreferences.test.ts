import { afterEach, expect, it } from 'vitest';
import { defaults, exportPreferences, navigationFor } from './uiPreferences';

afterEach(() => localStorage.clear());

it('проверяет разделы, дубли кнопок и изолирует аккаунты', () => {
  localStorage.setItem('dementia.navigation.1:admin', JSON.stringify({
    start: 'uptime', pinned: ['docs', 'unknown', 'docs'], shortcuts: ['events', 'events', 'plugin'],
  }));
  expect(navigationFor('1:admin')).toEqual({ start: 'uptime', pinned: ['docs'], shortcuts: defaults.shortcuts });
  expect(navigationFor('2:admin')).toEqual(defaults);
});

it('при экспорте не берёт посторонние ключи, другие профили и произвольные поля внутри настроек', () => {
  localStorage.setItem('third.party', 'private');
  localStorage.setItem('dementia.favorites.2:admin', '[987]');
  localStorage.setItem('dementia.favorites.1:admin', '[123,"private"]');
  localStorage.setItem('dementia.dashboard.1:admin', '[{"id":"traffic","value":"private"}]');
  localStorage.setItem('dementia.filters.1:admin', '[{"sort":"name","status":"ok","tag":"private"}]');
  const data = exportPreferences('1:admin');
  expect(data['dementia.favorites.1:admin']).toBe('[123]');
  expect(JSON.stringify(data)).not.toMatch(/private|987|third.party/);
});
