const jwt = require('jsonwebtoken');
const { getAuthUserById } = require('../core/security/authUserCache');

const optionalAuth = async (req, res, next) => {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return next();
  }

  try {
    const decoded = jwt.verify(header.split(' ')[1], process.env.JWT_ACCESS_SECRET);
    const user = await getAuthUserById(decoded.sub);
    if (!user || user.status === 'LOCKED') {
      req.user = null;
      return next();
    }
    if (user.password_changed_at && decoded.iat) {
      const changedMs = new Date(user.password_changed_at).getTime();
      const issuedMs = (Number(decoded.iat) + 1) * 1000;
      if (Number.isFinite(changedMs) && issuedMs < changedMs) {
        req.user = null;
        return next();
      }
    }
    req.user = decoded;
    req.authUser = user;
  } catch (err) {
    req.user = null;
  }

  return next();
};

module.exports = optionalAuth;
