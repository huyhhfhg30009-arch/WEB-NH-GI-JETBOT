import { relations } from 'drizzle-orm';
import {
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id),
  title: text('title').notNull(),
  author: text('author').notNull(),
  webappUrl: text('webapp_url').notNull(),
  thumbnailUrl: text('thumbnail_url'),
  description: text('description').notNull(),
  features: jsonb('features').$type<string[]>().notNull(),
  likes: integer('likes').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const projectRatings = pgTable('project_ratings', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id)
    .notNull(),
  reviewerName: text('reviewer_name').notNull(),
  stars: integer('stars').notNull(),
  comment: text('comment'),
  createdAt: timestamp('created_at').defaultNow(),
});

export const usersRelations = relations(users, ({ many }) => ({
  projects: many(projects),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(users, {
    fields: [projects.userId],
    references: [users.id],
  }),
  ratings: many(projectRatings),
}));

export const projectRatingsRelations = relations(projectRatings, ({ one }) => ({
  project: one(projects, {
    fields: [projectRatings.projectId],
    references: [projects.id],
  }),
}));
