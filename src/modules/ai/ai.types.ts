export interface GeminiAPIContent {
  role: string;
  parts: Array<{
    text?: string;
  }>;
}

export interface GeminiAPIResponse {
  candidates?: Array<{
    content?: {
      parts: Array<{
        text?: string;
      }>;
    };
    finishReason?: string;
  }>;
  error?: {
    code: string;
    message: string;
  };
}

export interface GeminiError {
  code: string;
  message: string;
  status?: number;
}

export interface GroceryAssistantRequest {
  message: string;
  conversationId?: string;
  catalogueContext?: {
    products: Array<{
      productId: string;
      name: string;
      price: number;
      discountPrice?: number;
      stock: number;
    }>;
  };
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