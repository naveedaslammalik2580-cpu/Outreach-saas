import { z } from 'zod'

export const templateSignatureModeSchema = z.enum(['NONE', 'BRAND_DEFAULT', 'SPECIFIC'])
export type TemplateSignatureMode = z.infer<typeof templateSignatureModeSchema>
export type TemplateSignatureConfig = { signatureMode: TemplateSignatureMode; signatureId: string | null }

export function validTemplateSignature(config: { signatureMode?: string; signatureId?: string | null }): boolean {
  return config.signatureMode === 'SPECIFIC'
    ? Boolean(config.signatureId)
    : (config.signatureMode === 'NONE' || config.signatureMode === 'BRAND_DEFAULT') && config.signatureId == null
}

export const templateSignatureError = 'Choose a specific signature, or leave signatureId empty for No Signature / Brand Default.'

/** Brand changes always discard the prior selection, including its id. */
export const brandDefaultSignature: TemplateSignatureConfig = { signatureMode: 'BRAND_DEFAULT', signatureId: null }
