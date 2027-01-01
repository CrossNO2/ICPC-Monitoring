export function validateAdminSetup(username: string, password: string) {
  return {
    username: username.length < 1 || username.length > 64 || /[^a-zA-Z0-9_.-]/.test(username)
      ? 'Tên đăng nhập phải dài 1–64 ký tự, chỉ gồm chữ cái không dấu, số, dấu gạch dưới, dấu chấm hoặc dấu gạch ngang.' : '',
    password: password.length < 12 || password.length > 512
      ? 'Mật khẩu phải dài từ 12 đến 512 ký tự.' : '',
  };
}

export class AdminCreatedLoginError extends Error {
  constructor() { super('Tài khoản quản trị đã được tạo. Không thể đăng nhập tự động; vui lòng đăng nhập lại.'); }
}

export function managerAuthError(error: unknown, setup: boolean) {
  if (error instanceof AdminCreatedLoginError) return error.message;
  return setup
    ? 'Không thể tạo tài khoản quản trị. Kiểm tra thông tin và kết nối rồi thử lại.'
    : 'Không thể đăng nhập. Kiểm tra tài khoản, mật khẩu và kết nối rồi thử lại.';
}
