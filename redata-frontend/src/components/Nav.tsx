import {Navbar, NavbarGroup, NavbarHeading} from '@blueprintjs/core';
import {Link} from 'react-router';

// Dense app bar: brand + primary navigation. Blueprint's navbar is a light,
// 50px bar; links get focus-visible outlines (see App.css) for keyboard use.
function Nav() {
    return (
        <Navbar>
            <NavbarGroup>
                <NavbarHeading>
                    <Link to="/" className="nav-brand">reData</Link>
                </NavbarHeading>
                <nav aria-label="Main" className="nav-links">
                    <Link to="/">Runs</Link>
                    <Link to="/search">Search</Link>
                </nav>
            </NavbarGroup>
        </Navbar>
    );
}

export default Nav;
