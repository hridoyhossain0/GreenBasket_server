import type { AuthUser } from '../../middlewares/auth.ts';
import { GeminiClient } from './gemini.client.ts';
import { checkRateLimit, resetRateLimit } from './rateLimiter.ts';

export interface GroceryAssistantRequest {
  message: string;
  conversationId?: string;
}

export interface GroceryAssistantResponse {
  answer: string;
  recommendations: Array<{
    productId: string;
    reason: string;
    product?: {
      productId: string;
      name: string;
      price: number;
      discountPrice?: number;
      stock: number;
    };
  }>;
}

export interface GroceryAssistantError {
  code: string;
  message: string;
}

export class AIService {
  private geminiClient: GeminiClient;

  constructor() {
    this.geminiClient = new GeminiClient();
  }

  async handleGroceryAssistant(
    req: { body: GroceryAssistantRequest; authUser: AuthUser }
  ): Promise<GroceryAssistantResponse> {
    // Check rate limit
    const rateResult = checkRateLimit(req.authUser.id);
    if (!rateResult.allowed) {
      throw new Error(`Rate limit exceeded. Try again later. (Remaining: ${rateResult.remaining})`);
    }

    try {
      const request: GroceryAssistantRequest = {
        message: req.body.message,
        conversationId: req.body.conversationId,
      };

      // Attach authUser to the request for rate limiting in the client
      (request as any).authUser = req.authUser;

      const response = await this.geminiClient.getGroceryAssistantResponse(request);

      if (!response) {
        throw new Error('No response from Gemini AI');
      }

      return {
        answer: response.answer,
        recommendations: response.recommendations,
      };
    } catch (error: any) {
      // Rate limit was already checked and handled in the client
      if (error.message?.includes('Rate limit')) {
        resetRateLimit(req.authUser.id);
      }

      if (error.message?.includes('quota')) {
        throw new Error('AI service quota exceeded. Please try again later.');
      }

      if (error.message?.includes('timed out')) {
        throw new Error('AI service is currently unavailable. Please try again.');
      }

      throw new Error(error.message || 'AI service error. Please try again.');
    }
  }
}

export const aiService = new AIService();
export default aiService;