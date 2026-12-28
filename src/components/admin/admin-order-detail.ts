/** Shared GET init for admin order detail, including a live supervisor approval. */
export function adminOrderDetailRequest(approvalToken?: string): RequestInit {
  return {
    cache: 'no-store',
    ...(approvalToken ? { headers: { 'x-supervisor-approval': approvalToken } } : {}),
  };
}

export function fetchAdminOrderDetail(id: string, approvalToken?: string) {
  return fetch(`/api/admin/orders/${id}`, adminOrderDetailRequest(approvalToken));
}
