// "Who's shopping?": the customer gives their email, and the shop loads their currency, delivery
// country (VAT) and coupons. No password: the brief puts authentication out of scope.
import {
  Button,
  Center,
  Divider,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { Email } from '@fena/shared';
import { ApiError } from '../api/client';
import { identify } from '../api/queries';
import { demoCustomers } from '../demo';
import { useSession } from '../session/session';

export function IdentifyPage() {
  const { email: signedInEmail, signIn } = useSession();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [formatError, setFormatError] = useState<string | null>(null);

  const identifyMutation = useMutation({
    mutationFn: identify,
    onSuccess: (profile) => {
      signIn(profile);
      void navigate('/shop');
    },
  });

  if (signedInEmail) return <Navigate to="/shop" replace />;

  const submit = (value: string) => {
    // The same email rule as the server (trimmed, lower-cased, valid format).
    const parsed = Email.safeParse(value);
    if (!parsed.success) {
      setFormatError('Enter a valid email address');
      return;
    }
    setFormatError(null);
    identifyMutation.mutate(parsed.data);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit(email);
  };

  const serverError = identifyMutation.error;
  const error =
    formatError ??
    (serverError &&
      (serverError instanceof ApiError && serverError.code === 'CUSTOMER_NOT_FOUND'
        ? 'We could not find a customer with this email address'
        : serverError.message));

  return (
    <Center mih="100vh" p="md">
      <Paper withBorder shadow="sm" radius="lg" p="xl" w="100%" maw={440}>
        <Stack>
          <div>
            <Title order={2}>Who&apos;s shopping?</Title>
            <Text c="dimmed" size="sm" mt={4}>
              Enter your email to see prices in your currency and your coupons.
            </Text>
          </div>

          <form onSubmit={onSubmit} noValidate>
            <Stack gap="sm">
              <TextInput
                label="Email"
                placeholder="you@example.com"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.currentTarget.value)}
                error={error}
                data-autofocus
              />
              <Button type="submit" loading={identifyMutation.isPending} fullWidth>
                Continue
              </Button>
            </Stack>
          </form>

          <Divider label="or try a demo customer" labelPosition="center" />

          <Stack gap={6}>
            {demoCustomers.map((c) => (
              <UnstyledButton
                key={c.email}
                onClick={() => {
                  setEmail(c.email);
                  submit(c.email);
                }}
                disabled={identifyMutation.isPending}
                p="xs"
                style={{
                  borderRadius: 'var(--mantine-radius-md)',
                  border: '1px solid var(--mantine-color-gray-3)',
                }}
              >
                <Text size="sm" fw={600}>
                  {c.name}
                </Text>
                <Text size="xs" c="dimmed">
                  {c.email} · {c.note}
                </Text>
              </UnstyledButton>
            ))}
          </Stack>
        </Stack>
      </Paper>
    </Center>
  );
}
