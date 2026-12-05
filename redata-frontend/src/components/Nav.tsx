import { Anchor, Group } from '@mantine/core';
import { Link } from 'react-router';

// Minimal top navigation shared by the pages.
function Nav() {
    return (
        <Group justify="space-between" mb="lg">
            <Anchor component={Link} to="/" underline="hover" fw={700} size="xl" c="dark">
                reData
            </Anchor>
            <Group gap="md">
                <Anchor component={Link} to="/search" underline="hover">
                    Search
                </Anchor>
            </Group>
        </Group>
    );
}

export default Nav;
