export type Money={amount_minor:number;currency:string};
export type ProviderMode='simulated'|'sandbox'|'testnet'|'production';
export type TenantContext={actorId:string;tenantId:string;roles:readonly string[]};
export type DomainEvent<T=unknown>={id:string;type:string;version:number;tenant_id:string|null;occurred_at:string;payload:T};
// Generate runtime validators from canonical OpenAPI/JSON Schema during foundation.
