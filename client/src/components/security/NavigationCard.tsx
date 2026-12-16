import { CORE_TABS, type CoreTabId } from '../../navigation';
import { defaults, type NavigationPrefs } from '../../uiPreferences';

export function NavigationCard({ value, change }: { value: NavigationPrefs; change: (next: NavigationPrefs) => void }) {
  const select = 'block w-full mt-1 rounded-lg bg-paper border border-line p-2 text-sm text-ink';
  const options = CORE_TABS.map(tab => <option key={tab.id} value={tab.id}>{tab.label}</option>);
  const move = (index: number, id: CoreTabId) => {
    const shortcuts = [...value.shortcuts];
    const previous = shortcuts.indexOf(id);
    if (previous !== -1) shortcuts[previous] = shortcuts[index];
    shortcuts[index] = id;
    change({ ...value, shortcuts });
  };
  return <section className="rounded-2xl bg-card border border-line p-6 space-y-4">
    <div className="flex flex-wrap justify-between gap-2">
      <h3 className="text-base font-semibold">Навигация</h3>
      <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => change(defaults)}>Сбросить навигацию</button>
    </div>
    <p className="text-xs text-muted">Настройки действуют сразу для вашей учётной записи в этом браузере. Прямые ссылки открывают указанный раздел.</p>
    <label className="block text-xs text-muted">Стартовая страница
      <select value={value.start} onChange={e => change({ ...value, start: e.target.value as CoreTabId })} className={select}>{options}</select>
    </label>
    <fieldset className="grid gap-3 sm:grid-cols-3">
      <legend className="text-sm mb-2">Нижнее меню на телефоне</legend>
      {value.shortcuts.map((id, i) => <label key={i} className="text-xs text-muted">Кнопка {i + 1}
        <select className={select} value={id} onChange={e => move(i, e.target.value as CoreTabId)}>{options}</select>
      </label>)}
    </fieldset>
    <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      <legend className="mb-2">Закрепить в начале своей группы</legend>
      {CORE_TABS.map(({ id, label }) => <label key={id} className="flex items-center gap-2 min-h-10">
        <input type="checkbox" checked={value.pinned.includes(id)} onChange={e =>
          change({ ...value, pinned: e.target.checked ? [...value.pinned, id] : value.pinned.filter(item => item !== id) })} />{label}
      </label>)}
    </fieldset>
  </section>;
}
