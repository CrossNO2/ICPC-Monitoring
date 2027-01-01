const messages: Record<string, string> = {
  UNAUTHENTICATED: 'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.',
  FORBIDDEN: 'Tài khoản không có quyền thực hiện thao tác này.',
  INVALID_CONTEST_URL: 'Liên kết contest Codeforces không hợp lệ. Kiểm tra lại đường dẫn contest.',
  INVALID_ALLOWED_HOSTS: 'Danh sách máy chủ phải có codeforces.com và chỉ gồm tên miền chính xác.',
  RESOLVER_UNAVAILABLE: 'Chưa thể mở băng. Chờ Codeforces công bố đầy đủ kết quả rồi thử lại.',
  VALIDATION_ERROR: 'Thông tin chưa hợp lệ. Kiểm tra các trường và thử lại.',
  VALIDATION: 'Thông tin chưa hợp lệ. Kiểm tra các trường và thử lại.',
};
export class SafeApiError extends Error {
  constructor(readonly code?: string, readonly status?: number) { super(messages[code ?? ''] ?? (status === 401 ? messages.UNAUTHENTICATED : 'Không thể thực hiện yêu cầu. Kiểm tra thông tin, kết nối và thử lại.')); }
}
export function safeApiError(error: unknown): SafeApiError {
  if (error instanceof SafeApiError) return error;
  const value = error as { code?: unknown; status?: unknown; message?: unknown } | null;
  const code = typeof value?.code === 'string' ? value.code : typeof value?.message === 'string' ? Object.keys(messages).find(code => value.message!.toString().includes(code)) : undefined;
  return new SafeApiError(code, typeof value?.status === 'number' ? value.status : undefined);
}
