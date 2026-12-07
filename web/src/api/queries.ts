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
  Country,
  CreateOrderRequest,
  Currency,
  CustomerProfile,
  Order,
  OrderListResponse,
  ProductsResponse,
  QuoteRequest,
  QuoteResponse,
  SimulatedOutcome,
} from '@fena/shared';
import { pollInterval } from '../lib/order-state';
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
  products: (currency: Currency, deliveryCountry: Country) =>
    ['products', currency, deliveryCountry] as const,
  quote: (request: QuoteRequest) => ['quote', request] as const,
  order: (orderId: string) => ['order', orderId] as const,
  customerOrders: (customerId: string) => ['orders', customerId] as const,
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

/** The catalogue in the customer's currency, with prices including their delivery country's VAT. */
export function useProducts(currency: Currency, deliveryCountry: Country) {
  return useQuery({
    queryKey: keys.products(currency, deliveryCountry),
    queryFn: () =>
      api<ProductsResponse>(`/products?currency=${currency}&deliveryCountry=${deliveryCountry}`),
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
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
}

/** One order, refreshed while a result is on its way (see pollInterval). */
export function useOrder(orderId: string) {
  return useQuery({
    queryKey: keys.order(orderId),
    queryFn: () => api<Order>(`/orders/${orderId}`),
    refetchInterval: (query) => (query.state.data ? pollInterval(query.state.data) : false),
  });
}

export function useCustomerOrders(customerId: string) {
  return useQuery({
    queryKey: keys.customerOrders(customerId),
    queryFn: () => api<OrderListResponse>(`/customers/${customerId}/orders`),
    select: (data) => data.orders,
    // Unpaid orders can expire while the list is open.
    refetchInterval: (query) =>
      query.state.data?.orders.some(
        (o) => o.paymentStatus === 'pending' || o.paymentStatus === 'refund_pending',
      )
        ? 5000
        : false,
  });
}

/**
 * After a payment or refund request: show the answer at once, then reload the order, because a
 * replayed request (same Idempotency-Key) returns the order as it was the first time.
 */
function useOrderAction<TVariables>(
  orderId: string,
  request: (variables: TVariables) => Promise<Order>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (order) => queryClient.setQueryData(keys.order(orderId), order),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.order(orderId) });
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
    },
  });
}

export const useStartPayment = (orderId: string) =>
  useOrderAction(
    orderId,
    ({ simulate, idempotencyKey }: { simulate: SimulatedOutcome; idempotencyKey: string }) =>
      api<Order>(`/orders/${orderId}/payments`, {
        method: 'POST',
        body: { simulate },
        idempotencyKey,
      }),
  );

export const useCancelOrder = (orderId: string) =>
  useOrderAction(orderId, ({ idempotencyKey }: { idempotencyKey: string }) =>
    api<Order>(`/orders/${orderId}/cancel`, { method: 'POST', idempotencyKey }),
  );

export const useRequestRefund = (orderId: string) =>
  useOrderAction(orderId, ({ idempotencyKey }: { idempotencyKey: string }) =>
    api<Order>(`/orders/${orderId}/refund`, { method: 'POST', idempotencyKey }),
  );
