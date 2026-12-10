import { z } from 'zod'
import { UUID_RE } from './docNames'
import { LIMITS } from './limits'

const HIDDEN_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}‪-‮⁦-⁩]/u

function cleanText(max: number, label: string) {
  return z
    .string()
    .transform((value) => value.replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .min(1, `${label} is required`)
        .max(max, `${label} can be at most ${max} characters`)
        .refine((value) => !HIDDEN_CHARACTERS.test(value), `${label} contains characters that are not allowed`),
    )
}

export const uuidSchema = z.string().regex(UUID_RE, 'Not a valid id')
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address').max(LIMITS.emailMax, 'Email is too long'))
export const displayNameSchema = cleanText(LIMITS.displayNameMax, 'Name')
export const workspaceNameSchema = cleanText(LIMITS.workspaceNameMax, 'Workspace name')
export const pageTitleSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .max(LIMITS.pageTitleMax, `Title can be at most ${LIMITS.pageTitleMax} characters`)
      .refine((value) => !HIDDEN_CHARACTERS.test(value), 'Title contains characters that are not allowed'),
  )

const commentText = z
  .string()
  .transform((value) => value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim())
  .pipe(
    z
      .string()
      .min(1, 'Write something first')
      .max(LIMITS.commentBodyMax, `A comment can be at most ${LIMITS.commentBodyMax} characters`)
      .refine((value) => !HIDDEN_CHARACTERS.test(value.replace(/\n/g, ' ')), 'The comment contains characters that are not allowed'),
  )

export const passwordSchema = z
  .string()
  .min(LIMITS.passwordMin, `Password must be at least ${LIMITS.passwordMin} characters`)
  .max(LIMITS.passwordMax, `Password can be at most ${LIMITS.passwordMax} characters`)

const roleForInvite = z.enum(['editor', 'viewer'])

export const signupBody = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema,
})

export const loginBody = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(LIMITS.passwordMax),
})

export const updateMeBody = z.strictObject({ displayName: displayNameSchema })

export const createWorkspaceBody = z.strictObject({ name: workspaceNameSchema })
export const updateWorkspaceBody = z.strictObject({ name: workspaceNameSchema })

export const updateMemberBody = z.strictObject({ role: z.enum(['owner', 'editor', 'viewer']) })

export const createInviteBody = z.strictObject({
  role: roleForInvite,
  expiresInHours: z.number().int().min(1).max(LIMITS.inviteMaxHours).default(LIMITS.inviteDefaultHours),
  maxUses: z.number().int().min(1).max(LIMITS.inviteMaxUses).default(LIMITS.inviteDefaultUses),
})

export const inviteTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid invite link')
export const inviteTokenBody = z.strictObject({ token: inviteTokenSchema })
export const demoTicketBody = z.strictObject({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid demo link') })
export const createPageBody = z.strictObject({ title: pageTitleSchema.default('') })
export const updatePageBody = z.strictObject({ title: pageTitleSchema })
export const versionLabelSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .max(LIMITS.versionLabelMax, `A label can be at most ${LIMITS.versionLabelMax} characters`)
      .refine((value) => !HIDDEN_CHARACTERS.test(value), 'The label contains characters that are not allowed'),
  )
export const createVersionBody = z.strictObject({ label: versionLabelSchema.default('') })
export const createThreadBody = z.strictObject({
  id: uuidSchema,
  body: commentText,
  quote: z
    .string()
    .transform((value) => value.replace(/\s+/g, ' ').trim().slice(0, LIMITS.commentQuoteMax))
    .refine((value) => !HIDDEN_CHARACTERS.test(value), 'The quoted text contains characters that are not allowed'),
})
export const replyBody = z.strictObject({ body: commentText })
export const resolveThreadBody = z.strictObject({ resolved: z.boolean() })
export const searchQuery = z.strictObject({
  q: z
    .string()
    .transform((value) => value.normalize('NFC').replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1, 'Type something to search for').max(LIMITS.searchQueryMax, 'That search is too long')),
  workspaceId: uuidSchema.optional(),
})
export const syncTokenBody = z.strictObject({ doc: z.string().max(100) })
export type SignupBody = z.infer<typeof signupBody>
export type LoginBody = z.infer<typeof loginBody>
export type CreateInviteBody = z.input<typeof createInviteBody>
