/** Users, teams and companies (G1). Rules live in services/users/policy.js and users.service.js. */
import catchAsync from '../utils/catchAsync.js';
import * as users from '../services/users/users.service.js';
import { visibleTeams } from '../services/users/access.service.js';

export const accessOptions = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.accessOptions(req.user, req.validated?.orgId)) });
});

export const listUsers = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.listUsers(req.user, req.validated || {})) });
});

export const createUser = catchAsync(async (req, res) => {
  res.status(201).json({ success: true, ...(await users.createUser(req.user, req.body)) });
});

export const updateUser = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.updateUser(req.user, req.params.userId, req.body)) });
});

export const resetPassword = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.resetPassword(req.user, req.params.userId)) });
});

export const listTeams = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.listTeams(req.user, req.validated || {})) });
});

export const createTeam = catchAsync(async (req, res) => {
  res.status(201).json({ success: true, ...(await users.createTeam(req.user, req.body)) });
});

export const updateTeam = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.updateTeam(req.user, req.params.teamId, req.body)) });
});

export const deleteTeam = catchAsync(async (req, res) => {
  await users.deleteTeam(req.user, req.params.teamId);
  res.json({ success: true });
});

export const listCompanies = catchAsync(async (req, res) => {
  res.json({ success: true, companies: await users.listCompanies() });
});

export const createCompany = catchAsync(async (req, res) => {
  res.status(201).json({ success: true, ...(await users.createCompany(req.user, req.body)) });
});

export const updateCompany = catchAsync(async (req, res) => {
  res.json({ success: true, ...(await users.updateCompany(req.user, req.params.orgId, req.body)) });
});

/** Manager view: the teams the signed-in user may filter by. */
export const myTeams = catchAsync(async (req, res) => {
  res.json({ success: true, teams: await visibleTeams(req.user) });
});
