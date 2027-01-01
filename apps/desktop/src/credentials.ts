export function credentials(value: unknown, setup = false): { username: string; password: string } {
  const input = value as { username?: unknown; password?: unknown } | null;
  if (!input || typeof input.username !== 'string' || typeof input.password !== 'string') {
    throw new Error('Thông tin đăng nhập không hợp lệ.');
  }
  if (setup) {
    if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(input.username)) {
      throw new Error('Tên đăng nhập phải có 1–64 ký tự: chữ cái không dấu, số, dấu chấm, gạch dưới hoặc gạch ngang.');
    }
    if (input.password.length < 12 || input.password.length > 512) {
      throw new Error('Mật khẩu quản trị phải có từ 12 đến 512 ký tự.');
    }
  } else if (!input.username.trim() || input.username.length > 100 || !input.password || input.password.length > 512) {
    throw new Error('Thông tin đăng nhập không hợp lệ.');
  }
  return { username: input.username, password: input.password };
}
