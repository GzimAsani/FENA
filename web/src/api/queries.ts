// Server state, through TanStack Query: caching, refetching and loading/error states in one place.
// Pages never call fetch directly.
import {
  keepPreviousData,
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  CreateOrderRequest,
  Currency,
  CustomerProfile,
  Order,
  ProductsResponse,
  QuoteRequest,
  QuoteResponse,
} from '@fena/shared';
import { api, ApiError } from './client';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A refused request (4xx) gives the same answer again; only network and server errors retry.
      retry: (failureCount, error) =>
        !(error instanceof ApiError && error.isClientError) && failureCount < 2,
    },
  },
});

export const keys = {
  customer: (email: string) => ['customer', email] as const,
  products: (currency: Currency) => ['products', currency] as const,
  quote: (request: QuoteRequest) => ['quote', request] as const,
  order: (orderId: string) => ['order', orderId] as const,
};

export const identify = (email: string) =>
  api<CustomerProfile>('/customers/identify', { method: 'POST', body: { email } });

/** The customer's profile: currency, delivery country, VAT rate and coupons. */
export function useCustomer(email: string | null) {
  return useQuery({
    queryKey: keys.customer(email ?? ''),
    queryFn: () => identify(email!),
    enabled: email !== null,
  });
}

export function useProducts(currency: Currency | undefined) {
  return useQuery({
    queryKey: keys.products(currency ?? 'GBP'),
    queryFn: () => api<ProductsResponse>(`/products?currency=${currency}`),
    enabled: currency !== undefined,
    select: (data) => data.products,
  });
}

/**
 * Prices the cart on the server, the same function that prices the order, so the total the
 * customer sees is the total they will pay. While a new quote loads, the previous one stays visible.
 */
export function useQuote(request: QuoteRequest | null) {
  return useQuery({
    queryKey: request ? keys.quote(request) : ['quote', 'empty'],
    queryFn: () => api<QuoteResponse>('/orders/quote', { method: 'POST', body: request }),
    enabled: request !== null,
    placeholderData: keepPreviousData,
  });
}

export function useCreateOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      request,
      idempotencyKey,
    }: {
      request: CreateOrderRequest;
      idempotencyKey: string;
    }) => api<Order>('/orders', { method: 'POST', body: request, idempotencyKey }),
    onSuccess: async (order) => {
      queryClient.setQueryData(keys.order(order.id), order);
      // Stock and the coupon are now reserved by this order.
      await queryClient.invalidateQueries({ queryKey: ['products'] });
      await queryClient.invalidateQueries({ queryKey: ['customer'] });
    },
  });
}

export function useOrder(orderId: string) {
  return useQuery({
    queryKey: keys.order(orderId),
    queryFn: () => api<Order>(`/orders/${orderId}`),
  });
}
