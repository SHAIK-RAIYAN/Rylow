export type CredentialSource = "flag" | "env" | "keychain" | "file" | "adc" | "none";

export type CredentialType = "api_key" | "oauth_token";

export interface CredentialEntry {
  type: CredentialType;
  value: string;
  createdAt: string;
  profile?: string | undefined;
  expiresAt?: string | undefined;
  refreshToken?: string | undefined;
}

export interface CredentialsFile {
  v: 1;
  entries: Record<string, CredentialEntry>;
}

export interface ResolvedCredential {
  source: CredentialSource;
  sourceDetail?: string | undefined;
  value: string;
  fingerprint: string;
  profile: string;
  type: CredentialType;
  expiresAt?: string | undefined;
}

export interface ProviderAuthStatus {
  providerId: string;
  hasCredential: boolean;
  source: CredentialSource;
  sourceDetail?: string | undefined;
  fingerprint?: string | undefined;
  profile: string;
  tier?: "free" | "paid" | undefined;
  acknowledged?: boolean | undefined;
  expiresAt?: string | undefined;
}

export interface ResolveCredentialOptions {
  flagKey?: string | undefined;
  profile?: string | undefined;
  envKey?: string | undefined;
}

export interface StoreCredentialOptions {
  profile?: string | undefined;
  preferFile?: boolean | undefined;
}
