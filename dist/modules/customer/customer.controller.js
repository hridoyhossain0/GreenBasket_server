import { getAuthUserOrThrow } from '../../middlewares/auth.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/http.js';
import { customerService } from './customer.service.js';
const getOverview = asyncHandler(async (req, res) => {
    const authUser = getAuthUserOrThrow(req);
    const overview = await customerService.getOverview(authUser);
    return sendSuccess(res, overview);
});
export const customerController = {
    getOverview,
};
export default customerController;
