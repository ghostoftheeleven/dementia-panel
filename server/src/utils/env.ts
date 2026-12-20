/** Старые установки и внешние EnvironmentFile могут использовать любой прежний префикс. */
export function panelEnv(name: string): string | undefined {
  return process.env[`VELAFALL_${name}`] ?? process.env[`DEMENTIA_${name}`] ?? process.env[`DEMENSION_${name}`];
}
