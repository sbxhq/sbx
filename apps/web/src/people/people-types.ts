export type Member = {
  id: string;
  userId: string;
  user: { name: string; email: string };
};

export type Invitation = { id: string; email: string; expiresAt: Date };
