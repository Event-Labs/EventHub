const userRepository = require('./users.repository');
const AppError = require('../../core/errors/AppError');
const authRepository = require('../auth/auth.repository');

function sanitizeAdminUser(user) {
  if (!user) return user;
  const { password_hash, security_check_result, deleted_at, ...safeUser } = user;
  return safeUser;
}

class UserService {
  async listUsers(filters) {
    const result = await userRepository.findAll(filters);
    return {
      ...result,
      users: Array.isArray(result.users) ? result.users.map(sanitizeAdminUser) : [],
    };
  }

  async getUserDetails(id) {
    const user = await userRepository.findById(id);
    if (!user) {
      throw new AppError('User not found', 404);
    }
    return sanitizeAdminUser(user);
  }

  async lockUser(id, { reason, duration, customDuration, adminId }) {
    if (adminId && String(id) === String(adminId)) {
      throw new AppError('Không thể tự khóa tài khoản của chính mình.', 400);
    }

    const user = await userRepository.findById(id);
    if (!user) throw new AppError('User not found', 404);

    const targetRoles = (Array.isArray(user.roles) ? user.roles : [user.role])
      .filter(Boolean)
      .map((r) => String(r).toUpperCase());
    if (targetRoles.includes('ADMIN') || targetRoles.includes('SUPER_ADMIN')) {
      throw new AppError('Không thể khóa tài khoản Quản trị viên qua thao tác này.', 403);
    }

    let lockedUntil = null;
    if (duration !== 'PERMANENT') {
      const now = new Date();
      if (duration === 'CUSTOM' && customDuration) {
        lockedUntil = new Date(customDuration);
      } else {
        const days = parseInt(duration);
        lockedUntil = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
      }
    }

    const updatedUser = await userRepository.updateStatus(id, {
      status: 'LOCKED',
      lock_reason: reason,
      locked_at: new Date(),
      locked_until: lockedUntil,
      locked_by: adminId,
    });

    // Invalidate all user sessions
    await authRepository.revokeAllUserSessions(id);

    return sanitizeAdminUser(updatedUser);
  }

  async unlockUser(id) {
    const user = await userRepository.findById(id);
    if (!user) throw new AppError('User not found', 404);

    const unlockedUser = await userRepository.unlock(id);
    return sanitizeAdminUser(unlockedUser);
  }
}

module.exports = new UserService();
