const MANUAL_IMPORT_SOURCE_KEYS = new Set(['kelivo'])

/** @param {{ sourceKey: string } | null | undefined} tool */
export function isManualImportSource(tool) {
  return Boolean(tool && MANUAL_IMPORT_SOURCE_KEYS.has(tool.sourceKey))
}

/** @template {{ sourceKey: string, status: string }} Tool @param {Tool[]} tools */
export function splitSettingsSources(tools) {
  const manualImportTools = tools.filter(isManualImportSource)
  const detectedTools = tools.filter((tool) => !isManualImportSource(tool))

  return {
    manualImportTools,
    activeDetectedTools: detectedTools.filter((tool) => tool.status !== 'not_found'),
    notFoundDetectedTools: detectedTools.filter((tool) => tool.status === 'not_found'),
  }
}
