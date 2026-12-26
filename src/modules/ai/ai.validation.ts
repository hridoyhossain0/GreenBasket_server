import { z } from 'zod';

export const groceryAssistantSchema = z.object({
  message: z
    .string()
    .min(1, 'Message is required')
    .max(1000, 'Message must be at most 1000 characters'),
  conversationId: z.string().optional(),
});

export type GroceryAssistantInput = z.infer<typeof groceryAssistantSchema>;

export const validateGroceryAssistantInput = (
  input: unknown
): GroceryAssistantInput => {
  const result = groceryAssistantSchema.safeParse(input);
  if (!result.success) {
    const errors = result.error.issues.map((e: { message: string }) => e.message).join(', ');
    throw new Error(`Validation failed: ${errors}`);
  }
  return result.data;
};