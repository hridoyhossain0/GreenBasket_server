import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiError } from '../../utils/apiError.js';
import { sendSuccess } from '../../utils/http.js';
import { usersService } from './users.service.js';
import { parseUpdateProfileInput } from './users.validation.js';
const requireAuthUser = (req) => {
    if (!req.authUser) {
        throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    return req.authUser;
};
const getMe = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const user = await usersService.getMe(authUser);
    return sendSuccess(res, user);
});
const updateMe = asyncHandler(async (req, res) => {
    const authUser = requireAuthUser(req);
    const input = parseUpdateProfileInput(req.body);
    const user = await usersService.updateMe(authUser, input);
    return sendSuccess(res, user);
});
export const usersController = {
    getMe,
    updateMe,
};
