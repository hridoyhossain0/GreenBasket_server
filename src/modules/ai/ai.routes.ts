import { Router } from 'express';
import { requireAuth, requireRole } from '../../middlewares/auth.ts';
import { aiService } from './ai.service.ts';
import { validateGroceryAssistantInput } from './ai.validation.ts';

export const aiRouter = Router();

aiRouter.post(
  '/grocery-assistant',
  requireAuth,
  requireRole('CUSTOMER'),
  async (req: any, res) => {
    try {
      const validated = validateGroceryAssistantInput(req.body);
      const response = await aiService.handleGroceryAssistant({
        body: validated,
        authUser: req.authUser,
      });
      return res.json(response);
    } catch (error: any) {
      console.error('AI grocery assistant error:', error);
      return res.status(500).json({
        code: 'AI_SERVICE_ERROR',
        message: error.message || 'AI service error. Please try again.',
      });
    }
  }
);

export default aiRouter;