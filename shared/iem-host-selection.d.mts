export type HostMatrixRow = {
  id: string; label: string; description: string; autonomy: string;
  approval_required: boolean; executor_id: string; selectable: boolean;
  reason: string | null; prerequisites: string[]; capability_ids: string[]; required_sources?: string[];
};
export type IemSourceOption = {id:string;provider:string;label:string;operation:string;selectable:boolean;reason:string|null;access:"READ"};
export type IemHostProjection = {
  schema_version: 1; scope_key: string; source_execution_id: string; executor_id: string;
  matrix_id: string; registry_revision: string; handoff_revision: string; state_fingerprint: string;
  observed_at: string; expires_at: string; budgets: string[]; rows: HostMatrixRow[];
  authority: "NONE"; dispatch: false; source_options?: IemSourceOption[];
  experimental_options?: {id:string;budget:string;trials:number}[];
};
export type HostSelectionInput = {
  selection_id: string; explicit_ids: string[]; confirmed_ids: string[];
  strategy: string; budget: string; failure_policy: string; selected_sources?: string[];
};
export type HostSelectionRequest = HostSelectionInput & {
  schema_version: 1; matrix_id: string; scope_key: string; source_execution_id: string;
  registry_revision: string; handoff_revision: string; state_fingerprint: string;
};
export type HostClosure = {state:"READY";explicit_ids:string[];resolved_ids:string[];added_ids:string[];approval_ids:string[]}
  | {state:"BLOCKED";code:string};
export function resolveHostSelection(projection:IemHostProjection,explicitIds:string[]):HostClosure;
export function hostSelectionRequest(projection:IemHostProjection,input:HostSelectionInput,now?:number):
  {state:"READY";request:HostSelectionRequest}|{state:"BLOCKED";code:string}|
  {state:"CONFIRM_DEPENDENCIES";explicit_ids:string[];resolved_ids:string[];added_ids:string[];approval_ids:string[]};
