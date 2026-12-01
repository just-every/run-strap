ALTER TABLE st_agent_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'studio' CHECK (scope IN ('studio', 'member-replies'));
