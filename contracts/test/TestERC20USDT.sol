//SPDX-License-Identifier: Unlicense
pragma solidity >=0.8.7;

// Follows mainnet USDT (0xdAC17F958D2ee523a2206206994597C13D831ec7) where it
// differs from a standard ERC20: transfers and approvals return nothing, and
// approve refuses to change a non-zero allowance to another non-zero one. It
// has no constructor, so tests can place its code at USDT's own address.
contract TestERC20USDT {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        require(!((amount != 0) && (allowance[msg.sender][spender] != 0)));
        allowance[msg.sender][spender] = amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            allowance[from][msg.sender] = allowed - amount;
        }
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}
