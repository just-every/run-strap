import surface from '../../../agent-surface.json'
import { ToolRefusal, type ClassId, type ToolContext, type ToolDefinition } from '../../modules/agent-door/index.ts'
import { branding } from '../brand.ts'
import { publicSchedule } from '../domain/booking-widget.ts'
import { loadSystem } from '../domain/store.ts'
import { studioSettings } from '../domain/studio.ts'
import { DomainError } from '../domain/types.ts'

const string = { type: 'string' }
const classProperties = { title: string, start: string, end: string, timeZone: string, available: { type: 'boolean' } }
const workspaceProperties = { name: string, timeZone: { type: ['string', 'null'] } }
const timetableProperties = {
  published: { type: 'boolean' },
  classes: { type: 'array', items: { type: 'object', properties: classProperties, required: Object.keys(classProperties), additionalProperties: false } },
}

function owner(ctx: ToolContext) {
  if (ctx.person.role !== 'owner') throw new ToolRefusal('forbidden')
}

const nativeTools: Record<string, Pick<ToolDefinition, 'title' | 'description' | 'outputSchema' | 'run'>> = {
  'strap.workspace.snapshot': {
    title: 'Studio identity',
    description: 'Read the installed studio name and its configured time zone.',
    outputSchema: { type: 'object', properties: workspaceProperties, required: Object.keys(workspaceProperties), additionalProperties: false },
    async run(_args, ctx) {
      owner(ctx)
      const { state } = await loadSystem(ctx.db)
      return { result: { name: branding.name, timeZone: studioSettings(state)?.timeZone ?? null } }
    },
  },
  'strap.classes.list': {
    title: 'Published class timetable',
    description: 'Read upcoming classes currently shown on the public timetable.',
    outputSchema: { type: 'object', properties: timetableProperties, required: Object.keys(timetableProperties), additionalProperties: false },
    async run(_args, ctx) {
      owner(ctx)
      try {
        const { classes } = await publicSchedule(ctx.db, ctx.origin, ctx.origin)
        const entries = classes.map(({ title, start, end, timeZone, available }) => ({ title, start, end, timeZone, available }))
        return { result: { published: true, classes: entries } }
      } catch (error) {
        if (error instanceof DomainError && error.code === 'schedule_unavailable') return { result: { published: false, classes: [] } }
        throw error
      }
    },
  },
}

export const studioTools: ToolDefinition[] = surface.tools.map(declaration => ({
  ...declaration,
  ...nativeTools[declaration.name],
  classes: declaration.classes as ClassId[],
  inputSchema: { type: 'object', additionalProperties: false },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  untrusted: true,
}))
