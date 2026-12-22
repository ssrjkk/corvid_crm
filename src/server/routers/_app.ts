import type { inferRouterOutputs } from "@trpc/server"
import { router } from "../trpc"
import { dealsRouter } from "./deals"
import { contactsRouter } from "./contacts"
import { companiesRouter } from "./companies"
import { tasksRouter } from "./tasks"
import { projectsRouter } from "./projects"
import { activitiesRouter } from "./activities"
import { leadsRouter } from "./leads"
import { pipelineRouter } from "./pipeline"
import { analyticsRouter } from "./analytics"
import { usersRouter } from "./users"
import { invoicesRouter } from "./invoices"
import { customFieldsRouter } from "./custom-fields"
import { presetsRouter } from "./presets"
import { onboardingRouter } from "./onboarding"
import { auditRouter } from "./audit"

export const appRouter = router({
  deals: dealsRouter,
  contacts: contactsRouter,
  companies: companiesRouter,
  tasks: tasksRouter,
  projects: projectsRouter,
  activities: activitiesRouter,
  leads: leadsRouter,
  pipeline: pipelineRouter,
  analytics: analyticsRouter,
  users: usersRouter,
  invoices: invoicesRouter,
  customFields: customFieldsRouter,
  presets: presetsRouter,
  onboarding: onboardingRouter,
  audit: auditRouter,
})

export type AppRouter = typeof appRouter
export type RouterOutputs = inferRouterOutputs<AppRouter>
